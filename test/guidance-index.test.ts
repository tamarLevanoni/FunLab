import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('guidance returns only verified excerpts and reloads a replaced index', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'funlab-guidance-'));
  const originalDirectory = process.cwd();
  const originalKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  t.after(async () => {
    process.chdir(originalDirectory);
    if (originalKey === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    else process.env.GOOGLE_GENERATIVE_AI_API_KEY = originalKey;
    await rm(folder, { recursive: true, force: true });
  });
  process.chdir(folder);
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-key';

  const { findGuidance } = await import('../src/server/rag/guidance-index');
  const { embeddingModel, embeddingDimensions } = await import('../src/server/rag/embeddings');
  const knowledge = join(folder, 'data', 'knowledge');
  const indexPath = join(knowledge, '.rag-index.json');
  const sourceUrl = 'https://example.com/test-guide';
  await mkdir(knowledge, { recursive: true });
  await writeFile(join(knowledge, 'sources.json'), JSON.stringify({ documents: [{
    id: 'test-guide', title: 'Test guide', url: sourceUrl, path: 'guides/test-guide.md',
    mediaType: 'text/markdown', sha256: '0'.repeat(64),
  }] }));

  const vector = Array<number>(embeddingDimensions).fill(0);
  vector[0] = 1;
  async function publishIndex(text: string) {
    const temporary = `${indexPath}.tmp`;
    await writeFile(temporary, JSON.stringify({
      model: embeddingModel, dimensions: embeddingDimensions, entries: [{ vector, passage: {
        id: 'test-guide#facilitation/1', guideId: 'test-guide', guideTitle: 'Test guide', sourcePath: 'guides/test-guide.md',
        headingPath: ['Facilitation'], startLine: 3, endLine: 3, text,
      } }],
    }));
    await rename(temporary, indexPath);
  }

  let selectedExcerpt = 'Give each child a turn.';
  let ungroundedAction: string | undefined;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith(':batchEmbedContents')) return Response.json({ embeddings: [{ values: vector }] });
    assert.ok(url.endsWith(':generateContent'), url);
    const result = { matches: [{ passageNumber: 1, excerpt: selectedExcerpt, action: ungroundedAction }] };
    return Response.json({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(result) }] }, finishReason: 'STOP' }] });
  });

  await publishIndex(selectedExcerpt);
  const [match] = await findGuidance('How can everyone join in?');
  assert.equal(match.excerpt, selectedExcerpt);
  assert.equal(match.sourceUrl, sourceUrl);

  ungroundedAction = 'Tell them to draw a hexagon.';
  await assert.rejects(findGuidance('How can everyone join in?'));
  ungroundedAction = undefined;

  selectedExcerpt = 'Give each child a clue.';
  await assert.rejects(findGuidance('How can everyone join in?'), /did not return a verified/);
  await publishIndex(selectedExcerpt);
  const [updated] = await findGuidance('How can everyone join in?');
  assert.equal(updated.excerpt, selectedExcerpt);
});
