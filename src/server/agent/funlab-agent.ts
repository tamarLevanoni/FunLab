import { randomUUID } from 'node:crypto';
import type { ChatRequest, ChatResponse } from '@/shared/chat-api-contract';
import type { Passage } from '../rag/chunking';
import { findGuidance } from '../rag/guidance-index';
import { findGameIdeas, findGameRules, type CatalogGame } from '../services/catalog-service';
import { composeGuidedReply } from './compose-guided-reply';
import type { ChatState, PendingQuestion } from './conversation-state';
import { answerText, formatGameIdeas, formatGameRules, formatGuidance } from './format-answer';
import { interpretMessage, type TurnInterpretation } from './interpret-message';

type AgentTurn = { status: 'answered'; response: ChatResponse } | { status: 'expired' | 'busy' };
type CatalogAction = Exclude<TurnInterpretation['catalogAction'], 'none'>;

// Apply explicit updates and attach a yes or no to the exact pending venue requirement.
function applyInterpretation(state: ChatState, { updates, pendingAnswer }: TurnInterpretation): ChatState {
  const request = { ...state.request, ...updates };
  let pendingQuestion = state.pendingQuestion;

  // A venue confirmation only applies at the location where it was given.
  if (updates.environment !== undefined && updates.environment !== state.request.environment) {
    request.venueConditions = undefined;
    if (pendingQuestion?.field === 'venueCondition') pendingQuestion = undefined;
  }
  if (updates.name !== undefined && updates.name !== state.request.name && pendingQuestion?.field === 'venueCondition') {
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

// Load checked recommendations or the documented rules requested for a particular game.
async function getCatalogGames(action: CatalogAction, state: ChatState): Promise<CatalogGame[]> {
  if (action === 'recommend') return findGameIdeas(state.request);

  const activity = await findGameRules(state.request.name, state.shownGames);
  return activity ? [{ activity, fit: null }] : [];
}

// Present the selected games and keep the clarification tied to one displayed game.
function replyWithGames(state: ChatState, games: CatalogGame[], guidance?: string) {
  const confirmed = games.some(({ fit }) => fit?.status === 'supported');
  const shownGames = games.map(({ activity: { id, name } }) => ({ id, name }));
  let pendingQuestion: PendingQuestion | undefined;

  // Ask about a documented venue condition first, then ask for group size if it is still unknown.
  if (!confirmed) {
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
    answer: [formatGameIdeas(games.map(({ activity }) => activity), confirmed), guidance, pendingQuestion?.text]
      .filter(Boolean).join('\n\n'),
    state: { ...state, pendingQuestion, shownGames },
  };
}

// Retrieve guide data for advice turns and let catalog replies survive an unavailable index.
async function retrieveGuidance(query?: string): Promise<Passage[]> {
  if (!query) return [];

  try {
    return await findGuidance(query);
  } catch {
    return [];
  }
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
    guidance = formatGuidance(passage, text);
  }

  return { games: selected, guidance };
}

// Run catalog lookup and guidance retrieval in parallel and compose only when both are available.
async function makeReply(state: ChatState, interpretation: TurnInterpretation, message: string) {
  const { catalogAction, guidanceQuery } = interpretation;

  // Use the interpretation's reply directly for turns that need neither source.
  if (catalogAction === 'none' && !guidanceQuery) {
    return { answer: interpretation.reply ?? answerText.greeting, state };
  }

  const [games, passages] = await Promise.all([
    catalogAction === 'none' ? [] : getCatalogGames(catalogAction, state),
    retrieveGuidance(guidanceQuery),
  ]);
  let guidance = guidanceQuery
    ? (passages[0] ? formatGuidance(passages[0]) : answerText.unavailableGuidance)
    : undefined;

  if (catalogAction === 'none') {
    return { answer: guidance ?? answerText.unavailableGuidance, state };
  }

  let selectedGames = games;
  // Make a second Gemini call only when it has both catalog games and guide passages to combine.
  if (guidanceQuery && games.length && passages.length) {
    try {
      const reply = await composeGuidedReply({
        message, request: state.request, catalogAction, guidanceQuery, games, passages,
      });
      const composed = applyGuidedReply(reply, games, passages);
      selectedGames = composed.games;
      guidance = composed.guidance;
    } catch {
      guidance = answerText.unavailableGuidance;
    }
  }

  if (catalogAction === 'recommend') return replyWithGames(state, selectedGames, guidance);

  const game = selectedGames[0]?.activity;
  return {
    answer: [game ? formatGameRules(game) : answerText.whichGame, guidance].filter(Boolean).join('\n\n'),
    state: game ? { ...state, shownGames: [{ id: game.id, name: game.name }] } : state,
  };
}

class FunLabAgent {
  // Keep each conversation's memory in this server process, scoped by conversation ID.
  private readonly conversations = new Map<string, ChatState>();
  private readonly activeTurns = new Set<string>();

  // Read, interpret, and save one turn for the requested conversation only.
  async run(input: ChatRequest): Promise<AgentTurn> {
    // Start a new conversation or look up the state for the ID supplied by the client.
    const conversationId = input.conversationId ?? randomUUID();
    const saved = this.conversations.get(conversationId);
    if (input.conversationId && !saved) return { status: 'expired' };

    // Allow only one turn at a time per conversation so overlapping turns cannot overwrite state.
    if (this.activeTurns.has(conversationId)) return { status: 'busy' };

    const previous = saved ?? { request: {}, shownGames: [] };
    this.activeTurns.add(conversationId);
    try {
      // Interpret the message with the saved context to decide whether to look up games or retrieve advice.
      const interpretation = await interpretMessage({ message: input.message, ...previous });

      // Prepare the updated state for this turn. Save it after the reply is ready.
      const updatedState = applyInterpretation(previous, interpretation);
      const next = await makeReply(updatedState, interpretation, input.message);

      // Save the state only after the reply is ready so a failed turn can be retried.
      this.conversations.set(conversationId, next.state);
      return { status: 'answered', response: { conversationId, answer: next.answer } };
    } finally {
      // Release the conversation for the next turn even if this one failed.
      this.activeTurns.delete(conversationId);
    }
  }
}

const agent = new FunLabAgent();

// Forward the API's validated request to the single server-side agent.
export function handleTurn(input: ChatRequest): Promise<AgentTurn> {
  return agent.run(input);
}
