import { google } from '@ai-sdk/google';
import { generateText, Output } from 'ai';
import type { z } from 'zod';

// Run one Gemini generation with the caller's instructions and validate its JSON output.
export async function generateStructuredOutput<Result>(
  input: object,
  systemInstruction: string,
  schema: z.ZodType<Result>,
  temperature?: number,
): Promise<Result> {
  if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    throw new Error('Set GOOGLE_GENERATIVE_AI_API_KEY to use the FunLab chat.');
  }

  // Serialize the caller's data as a user message and pass the task rules separately.
  const { output } = await generateText({
    model: google('gemini-3.5-flash-lite'),
    instructions: systemInstruction,
    messages: [{ role: 'user', content: JSON.stringify(input) }],
    output: Output.object<Result>({ schema }),
    temperature,
    maxRetries: 0,
  });

  return output;
}
