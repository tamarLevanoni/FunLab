import type { ChatState } from './conversation-state';
import { formatReply, type SourcedAnswer } from './format-answer';
import type { interpretMessage, TurnPlan } from './interpret-message';
import type { findGuidance } from '../rag/guidance-index';
import type { findGameIdeas } from '../services/catalog-service';
import type { findGameRules } from '../tools/catalog-tools';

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
  const plan = await dependencies.interpretMessage({ ...previous, message });
  const { history } = previous;
  const results = await resolveLookups(plan, history, dependencies);
  const reply = results.length ? formatReply(results) : { answer: plan.text, games: [], guidance: [] };
  const { answer, games, guidance } = reply;
  // Keep the catalog text and card order available for follow-up references.
  const assistant = [...guidance.map(({ excerpt, sourceTitle }) => `${excerpt}\nSource: ${sourceTitle}`), answer, ...games.map(({ name, instructions, constraints, fitNotes }) => [
    `${name}\n${instructions}`,
    constraints?.length ? `Space requirements: ${constraints.join(', ')}` : undefined,
    fitNotes.length ? `Check before playing: ${fitNotes.join(' ')}` : undefined,
  ].filter(Boolean).join('\n'))].filter(Boolean).join('\n\n');
  const recommended = results.find((result) => result.type === 'recommendations')?.result.games;

  return {
    reply,
    state: { request: plan.request, history: [...history, {
      user: message,
      assistant,
      games: games.length ? games.map(({ id, name }) => ({ id, name })) : undefined,
      recommendedGameIds: games.filter(({ id }) => recommended?.some(({ activity }) => activity.id === id)).map(({ id }) => id),
    }] },
  };
}

async function resolveLookups(plan: TurnPlan, history: ChatState['history'], dependencies: TurnDependencies) {
  const rankingQuery = plan.toolCalls.find((call) => call.toolName === 'recommendGames')?.input.rankingQuery;
  const rankingGuidance = rankingQuery
    ? dependencies.findGuidance(rankingQuery, { forRanking: true }).catch(() => 'unavailable' as const)
    : undefined;
  let catalogFailure: { reason: unknown } | undefined;
  const results = await Promise.all(plan.toolCalls.map(async (call): Promise<SourcedAnswer> => {
    try {
      if (call.toolName === 'findGuidance') {
        const { query } = call.input;
        const matches = await (query === rankingQuery && rankingGuidance ? rankingGuidance : dependencies.findGuidance(query));
        return { type: 'guidance', result: matches === 'unavailable' ? matches : matches[0] ?? 'insufficient' };
      }
      if (call.toolName === 'getGameRules') {
        const { game } = call.input;
        const visible = game && ('name' in game || history.some(({ games }) => games?.some(({ id }) => id === game.activityId)));
        return { type: 'rules', game: visible ? await dependencies.findGameRules(game) : null };
      }
      const excludeActivityIds = history.flatMap(({ recommendedGameIds }) => recommendedGameIds ?? []);
      const result = await dependencies.findGameIdeas({ ...plan.request, name: call.input.name }, {
        excludeActivityIds,
        guideMatches: await rankingGuidance,
      });
      return { type: 'recommendations', result };
    } catch (reason) {
      if (call.toolName === 'findGuidance') return { type: 'guidance', result: 'unavailable' };
      catalogFailure ??= { reason };
      return { type: 'unavailable' };
    }
  }));
  if (catalogFailure && !results.some((result) => result.type === 'recommendations' || result.type === 'rules'
    || (result.type === 'guidance' && typeof result.result !== 'string'))) {
    throw catalogFailure.reason;
  }
  return results;
}
