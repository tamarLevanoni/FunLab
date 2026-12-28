import type { ModelMessage } from 'ai';
import type { z } from 'zod';
import type { gameObjective, GroupConstraints, preferenceField } from '../tools/catalog-schema';

export type ActivityRequest = GroupConstraints & {
  objectives?: z.infer<typeof gameObjective>[];
  preferredFields?: z.infer<typeof preferenceField>[];
};

export type GameReference = { id: string; name: string };

export type ConversationTurn = {
  user: string;
  assistant: string;
  games?: GameReference[];
  recommendedGameIds?: string[];
};

export type ChatState = {
  request: ActivityRequest;
  history: ConversationTurn[];
};

export type TurnContext = ChatState & { message: string };

export function conversationMessages({ message, request, history }: TurnContext): ModelMessage[] {
  const messages: ModelMessage[] = [];
  const catalogReferences = history.flatMap(({ games }, index) => games ? [{ turn: index + 1, games }] : []);
  for (const { user, assistant } of history) {
    messages.push({ role: 'user', content: user }, { role: 'assistant', content: assistant });
  }
  messages.push({ role: 'user', content: JSON.stringify({ message, request, catalogReferences }) });
  return messages;
}
