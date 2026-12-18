import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { embeddingText, knowledgeDirectory, loadGuidePassages, passageSchema } from './chunking';
import { embedTexts, embeddingDimensions, embeddingModel } from './embeddings';

// Require the current embedding model and dimensions so saved vectors can be compared with new queries.
const indexSchema = z.object({
  model: z.literal(embeddingModel),
  dimensions: z.literal(embeddingDimensions),
  entries: z.array(z.object({
    passage: passageSchema,
    hash: z.string(),
    vector: z.array(z.number()).length(embeddingDimensions),
  })).min(1),
});

// Keep per-guide runs in separate files so a trial cannot replace the full index.
function indexPath(guideId?: string): string {
  if (guideId && !/^[a-z0-9-]+$/.test(guideId)) throw new Error('Invalid guidance source ID.');
  return resolve(knowledgeDirectory, `.rag-index${guideId ? `-${guideId}` : ''}.json`);
}

// Read a compatible saved index, allowing the first indexing run to start empty.
async function readIndex(path: string) {
  try {
    const text = await readFile(path, 'utf8');
    const result = indexSchema.safeParse(JSON.parse(text));
    return result.success ? result.data : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

// Index the selected guides and reuse vectors whose exact embedding text still matches.
export async function buildGuidanceIndex(guideId?: string) {
  const passages = await loadGuidePassages(guideId);
  if (!passages.length) throw new Error('The selected guides yielded no passages.');

  const path = indexPath(guideId);
  const previous = await readIndex(path);
  const vectors = new Map(previous?.entries.map(({ hash, vector }) => [hash, vector]));
  const inputs = passages.map((passage) => {
    const text = embeddingText(passage);
    const hash = createHash('sha256').update(text).digest('hex');
    return { passage, text, hash };
  });
  // Embed each distinct missing text once, even when multiple passages use it.
  const pending = [...new Map(inputs.map(({ hash, text }) => [hash, text])).entries()]
    .filter(([hash]) => !vectors.has(hash));

  for (let offset = 0; offset < pending.length; offset += 16) {
    const batch = pending.slice(offset, offset + 16);
    const embeddings = await embedTexts(batch.map(([, text]) => text), 'RETRIEVAL_DOCUMENT');
    batch.forEach(([hash], index) => vectors.set(hash, embeddings[index]));
  }

  const index = indexSchema.parse({
    model: embeddingModel,
    dimensions: embeddingDimensions,
    entries: inputs.map(({ passage, hash }) => ({ passage, hash, vector: vectors.get(hash) })),
  });

  // Publish the new index only after every passage has a valid vector.
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(index), 'utf8');
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }

  return { count: passages.length, embedded: pending.length };
}

// Retrieve the three closest passages and return their text and source locations.
export async function findGuidance(query: string, guideId?: string) {
  const text = query.trim();
  if (!text) throw new Error('Enter a guidance search query.');

  const index = await readIndex(indexPath(guideId));
  if (!index) throw new Error('Build the matching guidance index with npm run rag:index first.');

  // Embed just the search query at runtime because passage vectors are stored in the index.
  const [embedding] = await embedTexts([text], 'RETRIEVAL_QUERY');
  return index.entries.map(({ passage, vector }) => ({
    ...passage,
    // The vectors are normalized, so the dot product is their cosine similarity.
    score: vector.reduce((sum, value, index) => sum + value * embedding[index], 0),
  })).sort((left, right) => right.score - left.score || left.id.localeCompare(right.id)).slice(0, 3);
}
