import { randomUUID } from 'node:crypto';
import type { ChatRequest, ChatResponse } from '@/shared/chat-api-contract';
import { runConversationTurn } from '../temporal/client';

type AgentTurn = { status: 'answered'; response: ChatResponse } | { status: 'expired' | 'busy' };

// Match the chat API response to the outcome of the Temporal conversation Update.
export async function handleTurn(input: ChatRequest): Promise<AgentTurn> {
  const conversationId = input.conversationId ?? randomUUID();
  const result = await runConversationTurn({
    conversationId,
    message: input.message,
    startConversation: input.conversationId === undefined,
  });

  if (result.status !== 'answered') return result;
  return { status: 'answered', response: { conversationId, answer: result.answer } };
}
