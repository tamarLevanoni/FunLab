import { z } from 'zod';
import { maxGamesPerReply } from './chat-cards';

export const chatRequestSchema = z.object({
  message: z.string().trim().min(1),
  turnId: z.uuid(),
  conversationId: z.uuid().optional(),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;

const numberRange = z.object({ min: z.number().nullable(), max: z.number().nullable() }).nullable();
const gameCardSchema = z.object({
  id: z.string(),
  name: z.string(),
  instructions: z.string(),
  durationMinutes: numberRange,
  participantCount: numberRange,
  recommendedAge: numberRange,
  materials: z.array(z.string()).nullable(),
  environments: z.array(z.string()).nullable(),
  constraints: z.array(z.string()).nullable(),
  fitNotes: z.array(z.string()),
  showInstructions: z.boolean(),
});

const guidanceCardSchema = z.object({
  excerpt: z.string().min(1),
  sourceTitle: z.string().min(1),
  sourceUrl: z.url({ protocol: /^https$/ }),
});

const chatReplySchema = z.object({
  answer: z.string(),
  games: z.array(gameCardSchema).max(maxGamesPerReply),
  guidance: z.array(guidanceCardSchema),
});
export const chatResponseSchema = chatReplySchema.extend({ conversationId: z.uuid() });

export type GameCard = z.infer<typeof gameCardSchema>;
export type ChatReply = z.infer<typeof chatReplySchema>;
