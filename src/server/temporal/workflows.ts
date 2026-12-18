import {
  allHandlersFinished, ApplicationFailure, condition, defineUpdate, proxyActivities, setHandler, TemporalFailure,
} from '@temporalio/workflow';
import type { ChatState, PendingQuestion } from '../agent/conversation-state';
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

// Present the selected games and keep the clarification tied to one displayed game.
function replyWithGames(state: ChatState, games: CatalogGame[], guidance: string | undefined, legacyResult: boolean) {
  const confirmed = games.some(({ fit }) => fit?.status === 'supported');
  const shownGames = games.map(({ activity: { id, name } }) => ({ id, name }));
  let pendingQuestion: PendingQuestion | undefined;

  // Replay older Activity results using the clarification rules that produced their saved state.
  if (!confirmed && legacyResult) {
    for (const { activity, fit } of games) {
      const condition = fit?.checks.find((check) => check.field === 'venueCondition' && check.status === 'unknown')?.condition;
      if (condition) {
        pendingQuestion = {
          field: 'venueCondition',
          activityId: activity.id,
          condition,
          text: `${answerText.venueQuestion} ${condition}`,
        };
        break;
      }
    }
    if (!pendingQuestion && state.request.participantCount === undefined) {
      pendingQuestion = { field: 'participantCount', text: answerText.countQuestion };
    }
  }

  return {
    answer: [formatGameIdeas(games, confirmed), guidance, pendingQuestion?.text]
      .filter(Boolean).join('\n\n'),
    state: { ...state, pendingQuestion, shownGames },
  };
}

// Use the catalog records and passage IDs that were actually supplied to the composer.
function applyGuidedReply(
  reply: Awaited<ReturnType<typeof composeGuidedReply>>,
  games: CatalogGame[],
  passages: Passage[],
) {
  if (new Set(reply.gameIds).size !== reply.gameIds.length) {
    throw new Error('The reply selected a game more than once.');
  }
  const selected = reply.gameIds.map((id) => {
    const game = games.find(({ activity }) => activity.id === id);
    if (!game) throw new Error('The reply selected a game that was not supplied.');
    return game;
  });

  let guidance: string = answerText.insufficientGuidance;
  if (reply.advice) {
    const { passageId, text } = reply.advice;
    const passage = passages.find(({ id }) => id === passageId);
    if (!passage) throw new Error('The reply cited a passage that was not retrieved.');
    guidance = text;
  }

  return { games: selected, guidance };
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
    catalogAction === 'none' ? [] : lookupCatalog(catalogAction, state),
    guidanceQuery ? retrieveGuidance(guidanceQuery) : [],
  ]);
  if (catalog.status === 'rejected') throw catalog.reason;

  // Earlier Workflow histories and the rules Activity store the original array shape.
  const catalogResult = catalog.value;
  const games = Array.isArray(catalogResult) ? catalogResult : catalogResult.games;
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

  let guidance = guidanceQuery ? passageGuidance : undefined;
  let selectedGames = games;
  // Compose a combined reply only when both sources returned results.
  if (guidanceQuery && games.length && passages.length) {
    try {
      const reply = await composeGuidedReply({
        message, request: state.request, catalogAction, guidanceQuery, games, passages,
      });
      const composed = applyGuidedReply(reply, games, passages);
      selectedGames = Array.isArray(catalogResult) ? composed.games : games;
      guidance = composed.guidance;
    } catch {
      guidance = answerText.unavailableGuidance;
    }
  }

  if (catalogAction === 'recommend') {
    const question = Array.isArray(catalogResult) ? undefined : catalogResult.question;
    if (question) {
      return {
        answer: [guidance, question.text].filter(Boolean).join('\n\n'),
        state: { ...state, pendingQuestion: question, shownGames: [] },
      };
    }
    return replyWithGames(state, selectedGames, guidance, Array.isArray(catalogResult));
  }

  const game = selectedGames[0]?.activity;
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
