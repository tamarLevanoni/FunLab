import type { ChatReply } from '@/shared/chat-api-contract';

export const conversationWorkflowType = 'conversationWorkflow';
export const buildTurnReplyUpdate = 'buildTurnReply';
export const conversationTaskQueue = 'funlab-chat';

export type TurnSubmission = { turnId: string; message: string };
export type TurnResult = { status: 'answered'; reply: ChatReply } | { status: 'busy' };
