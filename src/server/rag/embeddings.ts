import { GoogleGenAI } from '@google/genai';

export const embeddingModel = 'gemini-embedding-001';
export const embeddingDimensions = 768;

// Embed documents or queries with the same model and normalize for cosine search.
export async function embedTexts(
  contents: string[],
  taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY',
): Promise<number[][]> {
  const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey) throw new Error('Set GOOGLE_GENERATIVE_AI_API_KEY before running guidance retrieval.');

  const gemini = new GoogleGenAI({ apiKey });
  const response = await gemini.models.embedContent({
    model: embeddingModel,
    contents,
    config: { outputDimensionality: embeddingDimensions, taskType },
  });

  if (response.embeddings?.length !== contents.length) {
    throw new Error('Gemini did not return one embedding for each input.');
  }

  // Unit-length vectors let retrieval use a dot product for cosine similarity.
  return response.embeddings.map(({ values }) => {
    if (values?.length !== embeddingDimensions || !values.every(Number.isFinite)) {
      throw new Error('Gemini returned an invalid embedding vector.');
    }
    const magnitude = Math.hypot(...values);
    if (!magnitude) throw new Error('Gemini returned an empty embedding vector.');
    return values.map((value) => value / magnitude);
  });
}
