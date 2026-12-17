import { z } from 'zod';

export const chatRequestSchema = z.object({
  message: z.string().trim().min(1),
  locale: z.enum(['he', 'en']).default('he'),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;

export type ChatResponse = {
  answer: string;
};
