import { z } from 'zod';

export const chatRequestSchema = z.object({
  message: z.string().trim().min(1),
  turnId: z.uuid(),
  conversationId: z.uuid().optional(),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;

export type ChatResponse = {
  conversationId: string;
  answer: string;
};
