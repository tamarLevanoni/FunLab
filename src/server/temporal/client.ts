import { Connection, WithStartWorkflowOperation, WorkflowClient, WorkflowNotFoundError } from '@temporalio/client';
import {
  buildTurnReplyUpdate,
  conversationTaskQueue,
  conversationWorkflowType,
  type TurnResult,
} from './turn-contract';
import type { conversationWorkflow } from './workflows';

// Use the Compose address when configured, with the SDK's local default for manual runs.
const workflowClient = new WorkflowClient({
  connection: Connection.lazy({ address: process.env.TEMPORAL_ADDRESS }),
});
const turnDeadlineMs = 120_000;

type RunTurnOptions = {
  conversationId: string;
  message: string;
  startConversation: boolean;
};

// Send a turn and start a Workflow only for a newly assigned conversation ID.
export async function runConversationTurn({
  conversationId,
  message,
  startConversation,
}: RunTurnOptions): Promise<TurnResult | { status: 'expired' }> {
  try {
    // Bound the HTTP wait even if the Worker never picks up the Update. An accepted Update may finish after this deadline.
    return await workflowClient.withDeadline(Date.now() + turnDeadlineMs, () => {
      if (startConversation) {
        const startWorkflowOperation = new WithStartWorkflowOperation<typeof conversationWorkflow>(conversationWorkflowType, {
          workflowId: conversationId,
          taskQueue: conversationTaskQueue,
          workflowIdConflictPolicy: 'FAIL',
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
        });

        return workflowClient.executeUpdateWithStart<typeof conversationWorkflow, TurnResult, [message: string]>(
          buildTurnReplyUpdate,
          { startWorkflowOperation, args: [message] },
        );
      }

      const conversation = workflowClient.getHandle(conversationId);
      return conversation.executeUpdate<TurnResult, [message: string]>(buildTurnReplyUpdate, { args: [message] });
    });
  } catch (error) {
    // Missing and closed conversations have the same expired outcome for a follow-up.
    if (!startConversation && error instanceof WorkflowNotFoundError) return { status: 'expired' };
    throw error;
  }
}
