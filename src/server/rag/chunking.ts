import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { RootContent } from 'mdast';
import { toString } from 'mdast-util-to-string';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { z } from 'zod';

export const knowledgeDirectory = resolve('data/knowledge');
const markdown = unified().use(remarkParse).use(remarkGfm);
const maxPassageWords = 400;

const sourceSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  url: z.url({ protocol: /^https$/ }),
  path: z.string().regex(/^guides\/[a-z0-9-]+\.md$/),
  mediaType: z.literal('text/markdown'),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export const passageSchema = z.object({
  id: z.string().min(1),
  guideId: sourceSchema.shape.id,
  guideTitle: sourceSchema.shape.title,
  sourcePath: sourceSchema.shape.path,
  headingPath: z.array(z.string()).min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  text: z.string().min(1),
});

export type Passage = z.infer<typeof passageSchema>;
type Source = z.infer<typeof sourceSchema>;
type Block = Pick<Passage, 'text' | 'startLine' | 'endLine'>;

// Count source words the same way as the Lev-Boots chunker.
function countWords(text: string): number {
  return text.trim().split(/\s+/).length;
}

// Keep the guide and section headings in the text that describes each vector.
export function embeddingText(passage: Passage): string {
  return `${passage.guideTitle}\n${passage.headingPath.join(' > ')}\n\n${passage.text}`;
}

// Turn source nodes into intact paragraphs, list items, or labeled table rows.
function readBlocks(node: RootContent, source: string): Block[] {
  if (node.type === 'table') {
    // Repeat column headings on each row so the passage makes sense on its own.
    const [header, ...rows] = node.children;
    const columns = header.children.map((cell) => toString(cell));
    return rows.map((row) => ({
      text: row.children.map((cell, index) => (
        `${columns[index]}: ${toString(cell).replace(/<br\s*\/?>/gi, ' ')}`
      )).join('\n'),
      startLine: row.position!.start.line,
      endLine: row.position!.end.line,
    }));
  }

  if (node.type === 'definition' || node.type === 'thematicBreak') return [];

  const nodes = node.type === 'list' ? node.children : [node];
  return nodes.map(({ position }) => ({
    text: source.slice(position!.start.offset, position!.end.offset).trim(),
    startLine: position!.start.line,
    endLine: position!.end.line,
  })).filter(({ text }) => text.length > 0);
}

// Fill passages up to the word limit while preserving each source block.
function groupBlocks(blocks: Block[], wordBudget: number): Block[][] {
  const groups: Block[][] = [];
  let group: Block[] = [];
  let words = 0;

  for (const block of blocks) {
    const size = countWords(block.text);
    if (size > wordBudget) {
      throw new Error(`The block starting on line ${block.startLine} exceeds the passage word budget.`);
    }
    if (words + size > wordBudget) {
      groups.push(group);
      group = [];
      words = 0;
    }
    group.push(block);
    words += size;
  }

  if (group.length > 0) groups.push(group);
  return groups;
}

// Chunk a guide at its heading boundaries and retain line numbers for citations.
function chunkGuide(guide: Source, source: string): Passage[] {
  const headings: { depth: number; text: string }[] = [];
  const passages: Passage[] = [];
  const sectionCounts = new Map<string, number>();
  let blocks: Block[] = [];

  // Finish the current section before entering another heading or file end.
  function flushSection() {
    const sectionBlocks = blocks;
    blocks = [];
    const headingPath = headings.slice(1).map(({ text }) => text);
    const section = headingPath.at(-1) ?? '';
    const cdcTips = /^How to Help Your |tips and activities continued$/i.test(section);
    if (!sectionBlocks.length || !section) return;
    // Use the CDC activity tips for retrieval and skip publication notes across all guides.
    if (guide.id === 'cdc-milestone-moments' && !cdcTips) return;
    if (headingPath.some((heading) => /^(Attribution and reproduction|Publication notice)$/i.test(heading))) return;

    const slug = headingPath.join(' ').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const occurrence = (sectionCounts.get(slug) ?? 0) + 1;
    sectionCounts.set(slug, occurrence);
    const prefix = `${guide.id}#${slug}${occurrence > 1 ? `~${occurrence}` : ''}`;
    const headingWords = countWords(`${guide.title} ${headingPath.join(' > ')}`);

    // Count the guide title and headings within the embedding word budget.
    const groups = groupBlocks(sectionBlocks, maxPassageWords - headingWords);
    groups.forEach((group, index) => {
      passages.push({
        id: `${prefix}/${index + 1}`,
        guideId: guide.id,
        guideTitle: guide.title,
        sourcePath: guide.path,
        headingPath,
        startLine: group[0].startLine,
        endLine: group[group.length - 1].endLine,
        text: group.map(({ text }) => text).join('\n\n'),
      });
    });
  }

  for (const node of markdown.parse(source).children) {
    if (node.type === 'heading') {
      flushSection();
      while (headings.length && headings[headings.length - 1].depth >= node.depth) headings.pop();
      headings.push({ depth: node.depth, text: toString(node).trim() });
    } else {
      blocks.push(...readBlocks(node, source));
    }
  }
  flushSection();

  return passages;
}

export async function loadGuideSources(): Promise<Source[]> {
  const manifestText = await readFile(resolve(knowledgeDirectory, 'sources.json'), 'utf8');
  const { documents } = z.object({ documents: z.array(sourceSchema).min(1) }).parse(JSON.parse(manifestText));
  return documents;
}

// Read the selected manifest entries and verify their local Markdown before chunking.
export async function loadGuidePassages(guideId?: string): Promise<Passage[]> {
  const documents = await loadGuideSources();
  const selected = guideId ? documents.filter(({ id }) => id === guideId) : documents;
  if (!selected.length) throw new Error(`Unknown guidance source: ${guideId}`);

  const chunks = await Promise.all(selected.map(async (guide) => {
    const source = await readFile(resolve(knowledgeDirectory, guide.path), 'utf8');
    if (createHash('sha256').update(source).digest('hex') !== guide.sha256) {
      throw new Error(`Guide checksum does not match sources.json: ${guide.path}`);
    }
    return chunkGuide(guide, source);
  }));

  return chunks.flat();
}
