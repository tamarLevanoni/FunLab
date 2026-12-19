import {
  allHandlersFinished, ApplicationFailure, condition, defineUpdate, proxyActivities, setHandler, TemporalFailure,
} from '@temporalio/workflow';
import type { ChatState } from '../agent/conversation-state';
import { answerText, formatGameIdeas, formatGameRules } from '../agent/format-answer';
import type { TurnInterpretation } from '../agent/interpret-message';
import type { Passage } from '../rag/chunking';
import type { CatalogGame } from '../services/catalog-service';
import type * as activities from './activities';
import { buildTurnReplyUpdate, type TurnResult } from './turn-contract';

const { interpretMessage, lookupCatalog, retrieveGuidance, composeGuidedReply } =
  proxyActivities<typeof activities>({
    // Include queue time and keep each external step to a single attempt.
    scheduleToCloseTimeout: '30 seconds',
    retry: { maximumAttempts: 1 },
  });

const replyUpdate = defineUpdate<TurnResult, [message: string]>(buildTurnReplyUpdate);

// Apply explicit updates and attach a yes or no to the exact pending venue requirement.
function applyInterpretation(state: ChatState, { updates, pendingAnswer }: TurnInterpretation): ChatState {
  const request = { ...state.request, ...updates };
  let pendingQuestion = state.pendingQuestion;
  const environmentChanged = updates.environment !== undefined && updates.environment !== state.request.environment;
  const gameChanged = updates.name !== undefined && updates.name !== state.request.name;

  // Saved venue answers belong to the location. The pending question also belongs to one game.
  if (environmentChanged) request.venueConditions = undefined;
  if (pendingQuestion?.field === 'venueCondition' && (environmentChanged || gameChanged)) {
    pendingQuestion = undefined;
  }

  if (pendingQuestion?.field === 'venueCondition' && pendingAnswer !== undefined) {
    const { activityId, condition } = pendingQuestion;
    request.venueConditions = {
      ...request.venueConditions,
      [activityId]: { ...request.venueConditions?.[activityId], [condition]: pendingAnswer },
    };
    pendingQuestion = undefined;
  }
  if (pendingQuestion?.field === 'participantCount' && updates.participantCount !== undefined) {
    pendingQuestion = undefined;
  }

  return { ...state, request, pendingQuestion };
}

// Validate the game and passage references before displaying the advice.
function guidanceFromReply(
  reply: Awaited<ReturnType<typeof composeGuidedReply>>,
  games: CatalogGame[],
  passages: Passage[],
) {
  if (new Set(reply.gameIds).size !== reply.gameIds.length) {
    throw new Error('The reply selected a game more than once.');
  }
  for (const id of reply.gameIds) {
    if (!games.some(({ activity }) => activity.id === id)) {
      throw new Error('The reply selected a game that was not supplied.');
    }
  }

  if (!reply.advice) return answerText.insufficientGuidance;
  const { passageId, text } = reply.advice;
  if (!passages.some(({ id }) => id === passageId)) {
    throw new Error('The reply cited a passage that was not retrieved.');
  }
  return text;
}

// Interpret the message, apply its changes, and build the reply from the required sources.
async function buildTurnReply(message: string, previous: ChatState = { request: {}, shownGames: [] }) {
  const interpretation = await interpretMessage({ message, ...previous });
  const { catalogAction, guidanceQuery } = interpretation;
  // Use the updated facts for the current search before advancing the saved state.
  const state = applyInterpretation(previous, interpretation);

  if (catalogAction === 'none' && !guidanceQuery) {
    return { answer: interpretation.reply ?? answerText.greeting, state };
  }

  // Wait for both parallel lookups before releasing the turn, even if the catalog fails.
  const [catalog, retrieval] = await Promise.allSettled([
    catalogAction === 'none' ? { games: [], question: undefined } : lookupCatalog(catalogAction, state),
    guidanceQuery ? retrieveGuidance(guidanceQuery) : [],
  ]);
  if (catalog.status === 'rejected') throw catalog.reason;

  const passages = retrieval.status === 'fulfilled' ? retrieval.value : [];
  const [firstPassage] = passages;
  const passageGuidance = firstPassage?.recommendation
    ? firstPassage.recommendation
    : retrieval.status === 'rejected' || firstPassage
      ? answerText.unavailableGuidance
      : answerText.insufficientGuidance;

  if (catalogAction === 'none') {
    return { answer: passageGuidance, state };
  }

  const { games, question } = catalog.value;
  let guidance = guidanceQuery ? passageGuidance : undefined;
  // Compose a combined reply only when both sources returned results.
  if (guidanceQuery && games.length && passages.length) {
    try {
      const reply = await composeGuidedReply({
        message, request: state.request, catalogAction, guidanceQuery, games, passages,
      });
      guidance = guidanceFromReply(reply, games, passages);
    } catch {
      guidance = answerText.unavailableGuidance;
    }
  }

  if (catalogAction === 'recommend') {
    if (question) {
      return {
        answer: [guidance, question.text].filter(Boolean).join('\n\n'),
        state: { ...state, pendingQuestion: question, shownGames: [] },
      };
    }
    const shownGames = games.map(({ activity: { id, name } }) => ({ id, name }));
    return {
      answer: [formatGameIdeas(games), guidance].filter(Boolean).join('\n\n'),
      state: { ...state, pendingQuestion: undefined, shownGames },
    };
  }

  const game = games[0]?.activity;
  return {
    answer: [game ? formatGameRules(game) : answerText.whichGame, guidance].filter(Boolean).join('\n\n'),
    state: game ? { ...state, shownGames: [{ id: game.id, name: game.name }] } : state,
  };
}

// Keep one conversation's state in its Workflow and answer one Update at a time.
export async function conversationWorkflow(): Promise<void> {
  let state: ChatState | undefined;
  let activeTurn = false;
  let firstTurnFailed = false;

  // Reject overlapping turns and save only a fully built reply's state.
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
