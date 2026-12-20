import type { ModelMessage } from 'ai';
import type { z } from 'zod';
import type { ClarificationReview } from '../services/catalog-service';
import type { checkInput, preferenceField, userGameObjective } from '../tools/catalog-schema';

// Keep the group's constraints across turns and scope venue answers by activity ID.
export type ActivityRequest = Omit<z.infer<typeof checkInput>['constraints'], 'venueConditions'> & {
  name?: string;
  objectives?: z.infer<typeof userGameObjective>[];
  preferredFields?: z.infer<typeof preferenceField>[];
  venueConditions?: Record<string, Record<string, boolean>>;
};

export type GameReference = { id: string; name: string };
export type VenueRequirement = { games: GameReference[]; condition: string };

export type ConversationTurn = {
  user: string;
  assistant: string;
  games?: GameReference[];
  venueQuestions?: { venueRevision: number; requirements: VenueRequirement[] };
  clarificationReview?: ClarificationReview | null;
  searchExplanation?: string | null;
};

export type ChatState = {
  request: ActivityRequest;
  venueRevision: number;
  history: ConversationTurn[];
};

export type TurnContext = ChatState & { message: string };

export function conversationMessages({ message, request, history, venueRevision }: TurnContext): ModelMessage[] {
  const messages: ModelMessage[] = [];
  const catalogReferences = history.flatMap(({ games, venueQuestions, searchExplanation }, index) => games || venueQuestions || searchExplanation
    ? [{ turn: index + 1, games, venueQuestions, searchExplanation: searchExplanation ?? undefined }]
    : []);
  for (const { user, assistant } of history) {
    messages.push({ role: 'user', content: user }, { role: 'assistant', content: assistant });
  }
  messages.push({ role: 'user', content: JSON.stringify({ message, request, venueRevision, catalogReferences }) });
  return messages;
}
