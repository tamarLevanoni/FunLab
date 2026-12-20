import {
  allHandlersFinished, ApplicationFailure, condition, defineUpdate, proxyActivities, setHandler, TemporalFailure,
} from '@temporalio/workflow';
import type { ChatState } from '../agent/conversation-state';
import { resolveTurn } from '../agent/resolve-turn';
import type * as activities from './activities';
import { buildTurnReplyUpdate, type TurnResult } from './turn-contract';

const turnActivities = proxyActivities<typeof activities>({
  // Include queue time and keep each external step to a single attempt.
  scheduleToCloseTimeout: '30 seconds',
  retry: { maximumAttempts: 1 },
});

const replyUpdate = defineUpdate<TurnResult, [message: string]>(buildTurnReplyUpdate);

export async function conversationWorkflow(): Promise<void> {
  let state: ChatState | undefined;
  let activeTurn = false;
  let firstTurnFailed = false;

  // Save a turn only once the user-facing reply is ready.
  setHandler(replyUpdate, async (message) => {
    if (activeTurn || firstTurnFailed) return { status: 'busy' };

    activeTurn = true;
    try {
      const next = await resolveTurn(message, turnActivities, state);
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
