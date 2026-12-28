import { Connection, WithStartWorkflowOperation, WorkflowClient, WorkflowNotFoundError } from '@temporalio/client';
import {
  buildTurnReplyUpdate,
  conversationTaskQueue,
  conversationWorkflowType,
  type TurnResult,
  type TurnSubmission,
} from './turn-contract';
import type { conversationWorkflow } from './workflows';

// Use the Compose address when configured, with the SDK's local default for manual runs.
const workflowClient = new WorkflowClient({
  connection: Connection.lazy({ address: process.env.TEMPORAL_ADDRESS }),
});
const turnDeadlineMs = 120_000;

type RunTurnOptions = TurnSubmission & {
  conversationId: string;
  startConversation: boolean;
};

export async function runConversationTurn({
  conversationId,
  turnId,
  message,
  startConversation,
}: RunTurnOptions): Promise<TurnResult | { status: 'expired' }> {
  const args: [TurnSubmission] = [{ turnId, message }];
  try {
    // Bound the HTTP wait even if the Worker never picks up the Update. An accepted Update may finish after this deadline.
    return await workflowClient.withDeadline(Date.now() + turnDeadlineMs, () => {
      if (startConversation) {
        const startWorkflowOperation = new WithStartWorkflowOperation<typeof conversationWorkflow>(conversationWorkflowType, {
          workflowId: conversationId,
          taskQueue: process.env.TEMPORAL_TASK_QUEUE ?? conversationTaskQueue,
          workflowIdConflictPolicy: 'USE_EXISTING',
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
        });

        return workflowClient.executeUpdateWithStart<typeof conversationWorkflow, TurnResult, [TurnSubmission]>(
          buildTurnReplyUpdate,
          { startWorkflowOperation, args },
        );
      }

      const conversation = workflowClient.getHandle(conversationId);
      return conversation.executeUpdate<TurnResult, [TurnSubmission]>(buildTurnReplyUpdate, { args });
    });
  } catch (error) {
    // Missing and closed conversations have the same expired outcome for a follow-up.
    if (!startConversation && error instanceof WorkflowNotFoundError) return { status: 'expired' };
    throw error;
  }
}
