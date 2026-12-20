import type { ChatRequest, ChatResponse } from '@/shared/chat-api-contract';
import { runConversationTurn } from '../temporal/client';

type AgentTurn = { status: 'answered'; response: ChatResponse } | { status: 'expired' | 'busy' };

// Match the chat API response to the outcome of the Temporal conversation Update.
export async function handleTurn(input: ChatRequest): Promise<AgentTurn> {
  // Retrying the first submission can find its Workflow before the browser has a conversation ID.
  const conversationId = input.conversationId ?? input.turnId;
  const result = await runConversationTurn({
    conversationId,
    message: input.message,
    turnId: input.turnId,
    startConversation: input.conversationId === undefined,
  });

  if (result.status !== 'answered') return result;
  return { status: 'answered', response: { conversationId, answer: result.answer } };
}
