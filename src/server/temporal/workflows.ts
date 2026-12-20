import { ApplicationFailure, condition, defineUpdate, proxyActivities, setHandler, TemporalFailure } from '@temporalio/workflow';
import type { ChatReply } from '@/shared/chat-api-contract';
import type { ChatState } from '../agent/conversation-state';
import { resolveTurn } from '../agent/resolve-turn';
import type * as activities from './activities';
import { buildTurnReplyUpdate, type TurnResult, type TurnSubmission } from './turn-contract';

const turnActivities = proxyActivities<typeof activities>({
  // Include queue time and keep each external step to a single attempt.
  scheduleToCloseTimeout: '30 seconds',
  retry: { maximumAttempts: 1 },
});

const replyUpdate = defineUpdate<TurnResult, [TurnSubmission]>(buildTurnReplyUpdate);

export async function conversationWorkflow(): Promise<void> {
  let state: ChatState | undefined;
  let activeTurn = false;
  const replies = new Map<string, ChatReply>();

  setHandler(replyUpdate, async ({ turnId, message }) => {
    // Busy and failed attempts can retry. Only a completed reply saves the submission's ID.
    const reply = replies.get(turnId);
    if (reply !== undefined) return { status: 'answered', reply };
    if (activeTurn) return { status: 'busy' };

    activeTurn = true;
    try {
      const next = await resolveTurn(message, turnActivities, state);
      state = next.state;
      replies.set(turnId, next.reply);
      return { status: 'answered', reply: next.reply };
    } catch (error) {
      // Fail the Update so the HTTP request receives an error without retrying the Workflow Task.
      throw error instanceof TemporalFailure ? error : ApplicationFailure.fromError(error);
    } finally {
      activeTurn = false;
    }
  });

  // Keep the conversation addressable for retries, including after a failed first turn.
  await condition(() => false);
}
