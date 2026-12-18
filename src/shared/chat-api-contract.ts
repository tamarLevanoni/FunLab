import { z } from 'zod';

// Omit the conversation ID on the first turn and send the returned ID on follow-ups.
export const chatRequestSchema = z.object({
  message: z.string().trim().min(1),
  conversationId: z.uuid().optional(),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;

export type ChatResponse = {
  conversationId: string;
  answer: string;
};
