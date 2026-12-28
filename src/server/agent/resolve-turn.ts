import type { ChatState } from './conversation-state';
import { formatSourcedReply, type SourcedAnswer } from './format-answer';
import type { interpretMessage, TurnPlan } from './interpret-message';
import type { findGuidance } from '../rag/guidance-index';
import type { findGameIdeas, findGameRules } from '../services/catalog-service';

type TurnDependencies = {
  interpretMessage: typeof interpretMessage;
  findGameIdeas: typeof findGameIdeas;
  findGameRules: typeof findGameRules;
  findGuidance: typeof findGuidance;
};

export async function resolveTurn(
  message: string,
  dependencies: TurnDependencies,
  previous: ChatState = { request: {}, history: [] },
) {
  const { toolCalls, request, text } = await dependencies.interpretMessage({ ...previous, message });
  const recommendation = toolCalls.findLast((call) => call.toolName === 'recommendGames');
  const state = {
    ...previous,
    request: recommendation ? { ...request, objectives: recommendation.input.objectives } : request,
  };
  const results = toolCalls.length ? await resolveTools(state, toolCalls, dependencies) : [];
  const reply = results.length ? formatSourcedReply(results) : { answer: text, games: [], guidance: [] };
  const { answer, games, guidance } = reply;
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
      recommendedGameIds: results.flatMap((result) =>
        result.type === 'recommendations' ? result.result.games.map(({ activity }) => activity.id) : []),
    }] },
  };
}

async function resolveTools(state: ChatState, calls: TurnPlan['toolCalls'], dependencies: TurnDependencies) {
  const results = await Promise.allSettled(calls.map(async (call): Promise<SourcedAnswer> => {
    switch (call.toolName) {
      case 'findGuidance': {
        const [tip] = await dependencies.findGuidance(call.input.query);
        return { type: 'guidance', result: tip ?? 'insufficient' };
      }
      case 'getGameRules': {
        const { game } = call.input;
        const known = game && ('name' in game || state.history.some(({ games }) => games?.some(({ id }) => id === game.activityId)));
        return { type: 'rules', game: known ? await dependencies.findGameRules(game) : null };
      }
      case 'recommendGames': {
        const { name, objectives, rankingQuery } = call.input;
        const excludeActivityIds = state.history.flatMap(({ recommendedGameIds }) => recommendedGameIds ?? []);
        const result = await dependencies.findGameIdeas({ ...state.request, name, objectives }, rankingQuery, { excludeActivityIds });
        return { type: 'recommendations', result };
      }
    }
  }));

  const answers = results.map((result, index): SourcedAnswer =>
    result.status === 'fulfilled' ? result.value
      : calls[index].toolName === 'findGuidance' ? { type: 'guidance', result: 'unavailable' }
        : { type: 'unavailable' });
  const catalogFailure = results.find((result, index) =>
    result.status === 'rejected' && calls[index].toolName !== 'findGuidance');
  // An available catalog answer or a verified tip can still be shown after a lookup fails.
  if (catalogFailure?.status === 'rejected' && !answers.some((answer) =>
    answer.type === 'rules' || answer.type === 'recommendations'
    || (answer.type === 'guidance' && typeof answer.result !== 'string'))) {
    throw catalogFailure.reason;
  }
  return answers;
}
