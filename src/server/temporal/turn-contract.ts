export const conversationWorkflowType = 'conversationWorkflow';
export const buildTurnReplyUpdate = 'buildTurnReply';
export const conversationTaskQueue = 'funlab-chat';

export type TurnSubmission = { turnId: string; message: string };
export type TurnResult = { status: 'answered'; answer: string } | { status: 'busy' };
