import type { ChatReply } from '@/shared/chat-api-contract';
import type { ChatState } from './conversation-state';
import { formatSourcedReply, type CatalogAnswer } from './format-answer';
import type { interpretMessage, TurnIntent, TurnPlan } from './interpret-message';
import type { findGuidance } from '../rag/guidance-index';
import type { findGameIdeas, findGameRules } from '../services/catalog-service';

type TurnDependencies = {
  interpretMessage: typeof interpretMessage;
  findGameIdeas: typeof findGameIdeas;
  findGameRules: typeof findGameRules;
  findGuidance: typeof findGuidance;
};
type SourcedIntent = Exclude<TurnIntent, { type: 'reply' | 'explainSearch' }>;

export async function resolveTurn(
  message: string,
  dependencies: TurnDependencies,
  previous: ChatState = { request: {}, history: [] },
) {
  const { intent, updates } = await dependencies.interpretMessage({ ...previous, message });
  const { withdrawnFacts = [], ...facts } = updates;
  const request = { ...previous.request, ...facts };
  for (const field of withdrawnFacts) delete request[field];
  if (intent.type === 'recommendGames') request.objectives = intent.objectives;
  const state = { ...previous, request };
  const { answer, games, guidance, searchExplanation } = intent.type === 'reply' ? { answer: intent.text, games: [], guidance: [] }
    : intent.type === 'explainSearch' ? { answer: explainSearch(state), games: [], guidance: [] }
      : await resolveSourcedReply(state, intent, dependencies);
  const reply: ChatReply = { answer, games, guidance };
  // Keep the catalog text and card order available for follow-up references.
  const assistant = [...guidance.map(({ action, sourceTitle }) => `${action}\nSource: ${sourceTitle}`), answer, ...games.map(({ name, instructions, constraints, fitNotes }) => [
    `${name}\n${instructions}`,
    constraints?.length ? `Space requirements: ${constraints.join(', ')}` : undefined,
    fitNotes.length ? `Check before playing: ${fitNotes.join(' ')}` : undefined,
  ].filter(Boolean).join('\n'))].filter(Boolean).join('\n\n');
  return {
    reply,
    state: { ...state, history: [...state.history, {
      user: message,
      assistant,
      games: games.length ? games.map(({ id, name }) => ({ id, name })) : undefined,
      recommended: intent.type === 'recommendGames' && games.length ? true : undefined,
      searchExplanation,
    }] },
  };
}

function explainSearch({ history }: ChatState): string {
  return history.findLast(({ searchExplanation }) => searchExplanation !== undefined)?.searchExplanation
    ?? 'Which search or requirement would you like me to explain?';
}

async function resolveSourcedReply(state: ChatState, intent: SourcedIntent, dependencies: TurnDependencies) {
  const query = intent.type === 'adviceWithoutGames' ? intent.query : intent.guidanceQuery;
  const [catalog, guidance] = await Promise.allSettled([
    readCatalog(state, intent, dependencies),
    query ? dependencies.findGuidance(query) : undefined,
  ]);

  const passage = guidance.status === 'fulfilled' ? guidance.value?.[0] : undefined;
  // A partial reply is useful when the other source has verified advice.
  if (catalog.status === 'rejected' && !passage) throw catalog.reason;
  return formatSourcedReply(
    catalog.status === 'fulfilled' ? catalog.value : { type: 'unavailable' },
    query ? passage ?? (guidance.status === 'rejected' ? 'unavailable' : 'insufficient') : undefined,
  );
}

async function readCatalog(
  state: ChatState,
  intent: SourcedIntent,
  { findGameIdeas, findGameRules }: TurnDependencies,
): Promise<CatalogAnswer | undefined> {
  if (intent.type === 'adviceWithoutGames') return undefined;
  if (intent.type === 'recommendGames') {
    const excludeActivityIds = state.history.flatMap(({ recommended, games = [] }) =>
      recommended ? games.map(({ id }) => id) : []);
    const result = await findGameIdeas(
      { ...state.request, name: intent.name },
      intent.rankingQuery ?? undefined,
      { excludeActivityIds },
    );
    return { type: 'recommendations', result };
  }

  const { game } = intent;
  if (!game) return { type: 'rules', game: null };
  if ('activityId' in game) {
    const seen = state.history.some(({ games }) => games?.some(({ id }) => id === game.activityId));
    if (!seen) return { type: 'rules', game: null };
  }
  return { type: 'rules', game: await findGameRules(game) };
}
