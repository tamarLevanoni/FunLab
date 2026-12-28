import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Connection, WorkflowClient } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import { POST } from '../src/app/api/chat/route';
import type { TurnContext } from '../src/server/agent/conversation-state';
import type { TurnPlan } from '../src/server/agent/interpret-message';
import { chatResponseSchema, type ChatRequest } from '../src/shared/chat-api-contract';

function postTurn(request: ChatRequest) {
  return POST(new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  }));
}

async function answerTurn(request: ChatRequest) {
  const response = await postTurn(request);
  assert.equal(response.status, 200);
  return chatResponseSchema.parse(await response.json());
}

test('the chat retries a submission without applying its correction twice', { timeout: 120_000 }, async (t) => {
  const taskQueue = `funlab-chat-test-${randomUUID()}`;
  const previousQueue = process.env.TEMPORAL_TASK_QUEUE;
  process.env.TEMPORAL_TASK_QUEUE = taskQueue;
  t.after(() => {
    if (previousQueue === undefined) delete process.env.TEMPORAL_TASK_QUEUE;
    else process.env.TEMPORAL_TASK_QUEUE = previousQueue;
  });
  const address = process.env.TEMPORAL_ADDRESS;
  const connection = await Connection.connect({ address });
  t.after(() => connection.close());
  const nativeConnection = await NativeConnection.connect({ address });
  t.after(() => nativeConnection.close());
  const client = new WorkflowClient({ connection });

  const initial = { turnId: randomUUID(), message: '12 children' };
  const correction = 'Four more joined';
  let firstAttempt = true;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const interpretMessage = t.mock.fn(async (context: TurnContext): Promise<TurnPlan> => {
    if (firstAttempt) {
      firstAttempt = false;
      throw new Error('Interpreter unavailable');
    }
    const previousCount = context.request.participantCount?.min ?? undefined;
    if (previousCount === 12) {
      entered.resolve();
      await release.promise;
    }
    const participantCount = previousCount === undefined ? 12 : previousCount + 4;
    return {
      request: { ...context.request, participantCount: { min: participantCount, max: participantCount } },
      toolCalls: [],
      text: `${participantCount} children now.`,
    };
  });
  const worker = await Worker.create({
    connection: nativeConnection,
    taskQueue,
    workflowsPath: require.resolve('../src/server/temporal/workflows'),
    activities: { interpretMessage },
  });

  await worker.runUntil(async () => {
    try {
      assert.equal((await postTurn(initial)).status, 503);
      const first = await answerTurn(initial);
      assert.equal(first.answer, '12 children now.');
      assert.deepEqual(await answerTurn(initial), first);
      assert.equal(interpretMessage.mock.callCount(), 2);

      const submission = { turnId: randomUUID(), conversationId: first.conversationId, message: correction };
      const inFlight = answerTurn(submission);
      await Promise.race([
        entered.promise,
        inFlight.then(() => assert.fail('The correction completed before its retry')),
      ]);
      assert.equal((await postTurn(submission)).status, 409);
      release.resolve();
      const completed = await inFlight;
      assert.equal(completed.answer, '16 children now.');
      assert.deepEqual(await answerTurn(submission), completed);

      const another = await answerTurn({ ...submission, turnId: randomUUID() });
      assert.equal(another.answer, '20 children now.');
      assert.deepEqual(await answerTurn(submission), completed);
      assert.deepEqual(interpretMessage.mock.calls.map(({ arguments: [context] }) => context.request.participantCount),
        [undefined, undefined, { min: 12, max: 12 }, { min: 16, max: 16 }]);
      assert.deepEqual(interpretMessage.mock.calls[3].arguments[0].history.map(({ user }) => user),
        [initial.message, correction]);
    } finally {
      release.resolve();
      await client.getHandle(initial.turnId).terminate('Finished testing').catch(() => undefined);
    }
  });
});
