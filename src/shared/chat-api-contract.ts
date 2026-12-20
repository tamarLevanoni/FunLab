import { z } from 'zod';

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
  recommendedGrades: z.object({ min: z.string().nullable(), max: z.string().nullable() }).nullable(),
  materials: z.array(z.string()).nullable(),
  environments: z.array(z.string()).nullable(),
  constraints: z.array(z.string()).nullable(),
  unmetPreferences: z.array(z.string()),
  guideEvidence: z.string().optional(),
  showInstructions: z.boolean(),
});

const chatReplySchema = z.object({ answer: z.string(), games: z.array(gameCardSchema) });
export const chatResponseSchema = chatReplySchema.extend({ conversationId: z.uuid() });

export type GameCard = z.infer<typeof gameCardSchema>;
export type ChatReply = z.infer<typeof chatReplySchema>;
export type ChatResponse = z.infer<typeof chatResponseSchema>;
