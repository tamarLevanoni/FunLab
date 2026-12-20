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
  previous: ChatState = { request: {}, venueRevision: 0, history: [] },
) {
  const plan = await dependencies.interpretMessage({ ...previous, message });
  const { invalidConfirmation, ...state } = applyFacts(previous, plan);
  const { intent } = plan;
  const { answer, games, venueQuestions, clarificationReview, searchExplanation } = invalidConfirmation
    ? { answer: 'Which requirement are you confirming for the current play area?', games: [] }
    : intent.type === 'reply' ? { answer: intent.text, games: [] }
      : intent.type === 'explainSearch'
        ? { answer: explainSearch(state), games: [] }
        : await resolveSourcedReply(state, intent, dependencies);
  // A named check stays active through clarification and ends when the game is shown.
  if (intent.type === 'recommendGames' && games.length) delete state.request.name;
  const reply: ChatReply = { answer, games };
  // Keep the catalog text and card order available for follow-up references.
  const assistant = [answer, ...games.map(({ name, instructions, unmetPreferences, guideEvidence }) => [
    `${name}\n${instructions}`,
    unmetPreferences.length ? `Unverified preferences: ${unmetPreferences.join(', ')}.` : undefined,
    guideEvidence ? `Rule supporting the guide recommendation: “${guideEvidence}”` : undefined,
  ].filter(Boolean).join('\n'))].filter(Boolean).join('\n\n');
  return {
    reply,
    state: { ...state, history: [...state.history, {
      user: message,
      assistant,
      games: games.length ? games.map(({ id, name }) => ({ id, name })) : undefined,
      venueQuestions,
      clarificationReview,
      searchExplanation,
    }] },
  };
}

function explainSearch({ history }: ChatState): string {
  return history.findLast(({ searchExplanation }) => searchExplanation !== undefined)?.searchExplanation
    ?? 'Which search or requirement would you like me to explain?';
}

function applyFacts(state: ChatState, { updates, venueConfirmations, intent }: TurnPlan) {
  const { venueChanged, withdrawnFacts = [], ...facts } = updates;
  const environment = facts.environment;
  const previousEnvironment = state.request.environment;
  const environmentChanged = typeof environment === 'object'
    ? typeof previousEnvironment !== 'object' || environment.other !== previousEnvironment.other
    : environment !== undefined && environment !== previousEnvironment;
  const moved = venueChanged || withdrawnFacts.includes('environment') || environmentChanged;
  const request = { ...state.request, ...facts };
  for (const field of withdrawnFacts) delete request[field];
  if (intent.type === 'recommendGames') request.objectives = intent.objectives;
  const venueRevision = moved ? state.venueRevision + 1 : state.venueRevision;
  if (moved) delete request.venueConditions;

  // The original questions supply the game IDs and venue revision.
  let venueConditions = request.venueConditions;
  for (const { questionTurn, questionNumber, met } of venueConfirmations) {
    const questions = state.history[questionTurn - 1]?.venueQuestions;
    const requirement = questions?.requirements[questionNumber - 1];
    if (!requirement || questions?.venueRevision !== venueRevision) {
      return { ...state, request, venueRevision, invalidConfirmation: true };
    }
    const { games, condition } = requirement;
    for (const { id } of games) {
      const conditions = { ...venueConditions?.[id] };
      if (met === null) delete conditions[condition];
      else conditions[condition] = met;

      venueConditions = { ...venueConditions, [id]: conditions };
      if (!Object.keys(conditions).length) delete venueConditions[id];
    }
  }
  return { ...state, request: { ...request, venueConditions }, venueRevision, invalidConfirmation: false };
}

async function resolveSourcedReply(state: ChatState, intent: SourcedIntent, dependencies: TurnDependencies) {
  const query = intent.type === 'guidance' ? intent.query : intent.guidanceQuery;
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
    state.venueRevision,
  );
}

async function readCatalog(
  state: ChatState,
  intent: SourcedIntent,
  { findGameIdeas, findGameRules }: TurnDependencies,
): Promise<CatalogAnswer | undefined> {
  if (intent.type === 'guidance') return undefined;
  if (intent.type === 'recommendGames') {
    const previousReview = state.history.findLast(({ clarificationReview }) => clarificationReview !== undefined)?.clarificationReview;
    const excludeActivityIds = state.request.name
      ? []
      : [...new Set(state.history.flatMap(({ games = [] }) => games.map(({ id }) => id)))];
    const result = await findGameIdeas(state.request, intent.rankingQuery ?? undefined, { previousReview, excludeActivityIds });
    return { type: 'recommendations', result };
  }

  const { game } = intent;
  if (!game) return { type: 'rules', game: null };
  if ('activityId' in game) {
    const seen = state.history.some(({ games, venueQuestions }) =>
      games?.some(({ id }) => id === game.activityId)
      || venueQuestions?.requirements.some(({ games }) => games.some(({ id }) => id === game.activityId)));
    if (!seen) return { type: 'rules', game: null };
  }
  return { type: 'rules', game: await findGameRules(game) };
}
