import {
  allHandlersFinished, ApplicationFailure, condition, defineUpdate, proxyActivities, setHandler, TemporalFailure,
} from '@temporalio/workflow';
import type { ChatState, ConversationTurn, TurnContext } from '../agent/conversation-state';
import { answerText, formatGameIdeas, formatGameRules, formatGuidance } from '../agent/format-answer';
import type { TurnPlan } from '../agent/interpret-message';
import type * as activities from './activities';
import { buildTurnReplyUpdate, type TurnResult } from './turn-contract';

const { interpretMessage, lookupCatalog, retrieveGuidance } =
  proxyActivities<typeof activities>({
    // Include queue time and keep each external step to a single attempt.
    scheduleToCloseTimeout: '30 seconds',
    retry: { maximumAttempts: 1 },
  });

const replyUpdate = defineUpdate<TurnResult, [message: string]>(buildTurnReplyUpdate);

function applyFacts(state: ChatState, { updates, venueConfirmations, tools }: TurnPlan) {
  const { venueChanged, ...facts } = updates;
  const moved = venueChanged || (facts.environment !== undefined && facts.environment !== state.request.environment);
  const request = { ...state.request, ...facts };
  const recommendation = tools.find((tool) => tool.tool === 'recommendGames');
  if (recommendation) request.objectives = recommendation.objectives;
  const venueRevision = moved ? state.venueRevision + 1 : state.venueRevision;
  if (moved) delete request.venueConditions;

  // A confirmation names a historical turn. Only catalog evidence supplies its game and condition.
  let venueConditions = request.venueConditions;
  for (const { questionTurn, met } of venueConfirmations) {
    const question = state.history[questionTurn - 1]?.venueQuestion;
    if (!question || question.venueRevision !== venueRevision) {
      return { ...state, request, venueRevision, invalidConfirmation: true };
    }
    const { game, condition } = question;
    venueConditions = { ...venueConditions, [game.id]: { ...venueConditions?.[game.id], [condition]: met } };
  }
  return { ...state, request: { ...request, venueConditions }, venueRevision, invalidConfirmation: false };
}

async function buildReply(context: TurnContext, plan: TurnPlan): Promise<Omit<ConversationTurn, 'user'>> {
  if (plan.reply !== undefined) return { assistant: plan.reply };

  const catalogTool = plan.tools.find((request) => request.tool !== 'retrieveGuidance');
  const guidanceTool = plan.tools.find((request) => request.tool === 'retrieveGuidance');
  if (catalogTool?.tool === 'getGameRules' && 'activityId' in catalogTool.game) {
    const { activityId } = catalogTool.game;
    const seen = context.history.some(({ games, venueQuestion }) =>
      games?.some(({ id }) => id === activityId) || venueQuestion?.game.id === activityId);
    if (!seen) return { assistant: answerText.whichGame };
  }

  // Wait for both lookups even if one fails so the Update cannot release another turn early.
  const [catalog, retrieval] = await Promise.allSettled([
    catalogTool && lookupCatalog(catalogTool, context.request),
    guidanceTool ? retrieveGuidance(guidanceTool.query) : [],
  ]);
  if (catalog.status === 'rejected') throw catalog.reason;

  const passage = retrieval.status === 'fulfilled' ? retrieval.value[0] : undefined;
  const guidance = retrieval.status === 'rejected'
    ? answerText.unavailableGuidance
    : passage ? formatGuidance(passage) : answerText.insufficientGuidance;
  if (!catalogTool || !catalog.value) return { assistant: guidance };

  const { games, clarification, guidance: rankingGuidance } = catalog.value;

  const game = games[0]?.activity;
  const catalogAnswer = catalogTool.tool === 'recommendGames'
    ? clarification?.text ?? formatGameIdeas(games)
    : game ? formatGameRules(game) : answerText.whichGame;
  return {
    assistant: [...new Set([catalogAnswer, rankingGuidance, guidanceTool && guidance].filter(Boolean))].join('\n\n'),
    games: games.length ? games.map(({ activity: { id, name } }) => ({ id, name })) : undefined,
    venueQuestion: clarification?.venue && { ...clarification.venue, venueRevision: context.venueRevision },
  };
}

async function buildTurnReply(message: string, previous: ChatState = { request: {}, venueRevision: 0, history: [] }) {
  const plan = await interpretMessage({ ...previous, message });
  const { invalidConfirmation, ...state } = applyFacts(previous, plan);
  const reply = invalidConfirmation ? { assistant: answerText.whichRequirement } : await buildReply({ ...state, message }, plan);
  return {
    answer: reply.assistant,
    state: { ...state, history: [...state.history, { user: message, ...reply }] },
  };
}

export async function conversationWorkflow(): Promise<void> {
  let state: ChatState | undefined;
  let activeTurn = false;
  let firstTurnFailed = false;

  // Save a turn only once the user-facing reply is ready.
  setHandler(replyUpdate, async (message) => {
    if (activeTurn || firstTurnFailed) return { status: 'busy' };

    activeTurn = true;
    try {
      const next = await buildTurnReply(message, state);
      state = next.state;
      return { status: 'answered', answer: next.answer };
    } catch (error) {
      firstTurnFailed = state === undefined;
      // Fail the Update so the HTTP request receives an error without retrying the Workflow Task.
      throw error instanceof TemporalFailure ? error : ApplicationFailure.fromError(error);
    } finally {
      activeTurn = false;
    }
  });

  // A failed first turn never returns a conversation ID, so close it after sending its error.
  await condition(() => firstTurnFailed && allHandlersFinished());
}
