import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Connection, WorkflowClient } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import { conversationMessages, type TurnContext } from '../agent/conversation-state';
import { interpretMessage, turnPlanSchema, type TurnPlan } from '../agent/interpret-message';
import { lookupCatalog } from './activities';
import { buildTurnReplyUpdate, conversationWorkflowType, type TurnResult } from './turn-contract';

test('Gemini receives the exact earlier messages, current facts and numbered catalog references', () => {
  const venueQuestion = { game: { id: 'game', name: 'Game' }, condition: 'four corners', venueRevision: 1 };
  const messages = conversationMessages({
    message: 'Yes, and four more joined.', request: { participantCount: 12 }, venueRevision: 1,
    history: [
      { user: 'Can we play it with 12?', assistant: 'Do you have four corners?', venueQuestion },
      { user: 'What are the rules?', assistant: 'Choose a corner.' },
    ],
  });
  assert.deepEqual(messages.slice(0, -1), [
    { role: 'user', content: 'Can we play it with 12?' },
    { role: 'assistant', content: 'Do you have four corners?' },
    { role: 'user', content: 'What are the rules?' },
    { role: 'assistant', content: 'Choose a corner.' },
  ]);
  const latest = messages.at(-1);
  assert.equal(latest?.role, 'user');
  assert.ok(typeof latest.content === 'string');
  assert.deepEqual(JSON.parse(latest.content), {
    message: 'Yes, and four more joined.', request: { participantCount: 12 }, venueRevision: 1,
    catalogReferences: [{ turn: 1, venueQuestion }],
  });
});

test('tool plans require exactly one response path and valid tool requests', () => {
  const input = { updates: {}, venueConfirmations: [] };
  const recommend = { tool: 'recommendGames', objectives: [], guideQuery: null };
  const guidance = { tool: 'retrieveGuidance', query: 'How can children choose a turn?' };
  assert.ok(turnPlanSchema.safeParse({ ...input, tools: [], reply: 'Which group will play?' }).success);
  assert.ok(turnPlanSchema.safeParse({ ...input, tools: [recommend, guidance] }).success);
  assert.ok(turnPlanSchema.safeParse({ ...input, tools: [{ ...recommend, guideQuery: 'What game mechanics support cooperation?' }] }).success);
  for (const plan of [
    { tools: [] },
    { tools: [recommend], reply: 'I already checked.' },
    { tools: [recommend, { tool: 'getGameRules', game: { name: 'Four Corners' } }] },
    { tools: [guidance, guidance] },
    { tools: [{ tool: 'recommendGames', guideQuery: null }] },
    { tools: [{ tool: 'recommendGames', objectives: [] }] },
    { tools: [{ ...recommend, objectives: [{ description: 'Say names', priority: 'required', searchTerms: ['name'] }] }] },
    { tools: [{ tool: 'getGameRules' }] },
    { tools: [{ tool: 'unregisteredTool' }] },
  ]) assert.equal(turnPlanSchema.safeParse({ ...input, ...plan }).success, false);
});

test('a priority-only turn makes the stored time required and preserves other preferences', async (t) => {
  const originalKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-key';
  t.after(() => {
    if (originalKey === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    else process.env.GOOGLE_GENERATIVE_AI_API_KEY = originalKey;
  });
  const modelPlan = {
    updates: { priorities: { availableMinutes: 'required' } },
    venueConfirmations: [],
    tools: [{ tool: 'recommendGames', objectives: [], guideQuery: null }],
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(modelPlan) }] }, finishReason: 'STOP' }],
  }));

  const request: TurnContext['request'] = {
    availableMinutes: 10, environment: 'classroom', preferredFields: ['availableMinutes', 'environment'],
  };
  const plan = await interpretMessage({
    request, message: 'The time limit is strict.', venueRevision: 0, history: [],
  });
  assert.deepEqual(plan.updates, { preferredFields: ['environment'] });
  assert.deepEqual({ ...request, ...plan.updates }, {
    availableMinutes: 10, environment: 'classroom', preferredFields: ['environment'],
  });
});

test('the Workflow uses chronological history and dispatches only requested tools', { timeout: 120_000 }, async (t) => {
  const address = process.env.TEMPORAL_ADDRESS;
  const connection = await Connection.connect({ address });
  t.after(() => connection.close());
  const nativeConnection = await NativeConnection.connect({ address });
  t.after(() => nativeConnection.close());

  const recommend: TurnPlan['tools'] = [{ tool: 'recommendGames', objectives: [], guideQuery: null }];
  const empty = { updates: {}, venueConfirmations: [] };
  const setup = { name: 'Four Corners', environment: 'classroom', participantCount: 12, ageYears: 8, availableMinutes: 10 };
  const explanation = 'Point to four separate corners the children can identify. Can they tell them apart?';
  const venueQuestion = 'Can the play area meet this requirement? four identifiable corners';
  const condition = 'four identifiable corners';
  const gameId = 'playworks-four-corners';
  const guide = {
    id: 'tip', guideId: 'guide', guideTitle: 'Play guide', sourcePath: 'guides/guide.md', headingPath: ['Turns'],
    startLine: 1, endLine: 1, text: 'Show how to take turns.', recommendation: 'Show how to take turns.',
  };
  const plans: Record<string, TurnPlan> = {
    start: { ...empty, updates: setup, tools: [...recommend] },
    confused: { ...empty, tools: [], reply: explanation },
    rules: { ...empty, tools: [{ tool: 'getGameRules', game: { activityId: gameId } }] },
    ambiguous: { ...empty, tools: [], reply: 'Which question did you mean?' },
    confirm: { ...empty, updates: { participantCount: 16 }, venueConfirmations: [{ questionTurn: 1, met: true }], tools: [...recommend] },
    moved: { ...empty, updates: { venueChanged: true }, tools: [], reply: 'We are considering the new classroom.' },
    stale: { ...empty, venueConfirmations: [{ questionTurn: 1, met: true }], tools: [...recommend] },
    'catalog failure': { ...empty, updates: { participantCount: 88 }, tools: [...recommend] },
    advice: { ...empty, tools: [{ tool: 'retrieveGuidance', query: 'taking turns' }] },
    combined: { ...empty, updates: { availableMinutes: 20 }, tools: [...recommend, { tool: 'retrieveGuidance', query: 'playing together' }] },
    'guidance failure': { ...empty, tools: [...recommend, { tool: 'retrieveGuidance', query: 'offline' }] },
    hold: { ...empty, tools: [], reply: 'Okay.' },
    separate: { ...empty, updates: { participantCount: 4 }, tools: [], reply: 'Understood.' },
  };

  const holdEntered = Promise.withResolvers<void>();
  const releaseHold = Promise.withResolvers<void>();
  const catalogEntered = Promise.withResolvers<void>();
  const guidanceEntered = Promise.withResolvers<void>();
  const interpret = t.mock.fn(async (context: TurnContext) => {
    if (context.message === 'hold') {
      holdEntered.resolve();
      await releaseHold.promise;
    }
    const plan = plans[context.message];
    assert.ok(plan, `Unexpected test turn: ${context.message}`);
    return plan;
  });
  const catalog = t.mock.fn(async (...[tool, request]: Parameters<typeof lookupCatalog>) => {
    if (request.participantCount === 88) throw new Error('Catalog unavailable');
    if (request.availableMinutes === 20) {
      catalogEntered.resolve();
      await guidanceEntered.promise;
    }
    return lookupCatalog(tool, request);
  });
  const retrieve = t.mock.fn(async (query: string) => {
    if (query === 'playing together') {
      guidanceEntered.resolve();
      await catalogEntered.promise;
    }
    if (query === 'offline') throw new Error('Guides unavailable');
    return [guide];
  });

  const taskQueue = `funlab-workflow-test-${randomUUID()}`;
  const worker = await Worker.create({
    connection: nativeConnection, taskQueue, workflowsPath: require.resolve('./workflows'),
    activities: { interpretMessage: interpret, lookupCatalog: catalog, retrieveGuidance: retrieve },
  });
  const client = new WorkflowClient({ connection });
  const start = () => client.start(conversationWorkflowType, { taskQueue, workflowId: randomUUID(), workflowExecutionTimeout: '90 seconds' });

  await worker.runUntil(async () => {
    const main = await start();
    const separate = await start();
    const send = (message: string, handle = main) =>
      handle.executeUpdate<TurnResult, [message: string]>(buildTurnReplyUpdate, { args: [message] });
    const answer = async (message: string, handle = main) => {
      const result = await send(message, handle);
      assert.equal(result.status, 'answered');
      return result.answer;
    };
    const input = (message: string) => {
      const call = interpret.mock.calls.find(({ arguments: [context] }) => context.message === message);
      assert.ok(call, `Missing model input for ${message}`);
      return call.arguments[0];
    };

    try {
      assert.equal(await answer('start'), venueQuestion);
      assert.equal(await answer('confused'), explanation);
      assert.equal(catalog.mock.callCount(), 1);
      assert.equal(retrieve.mock.callCount(), 0);
      const rules = await answer('rules');
      assert.match(rules, /^Four Corners\n/);
      assert.equal(await answer('ambiguous'), 'Which question did you mean?');
      assert.equal(await answer('separate', separate), 'Understood.');
      assert.deepEqual(input('separate').history, []);

      assert.match(await answer('confirm'), /These games fit[\s\S]+Four Corners/);
      assert.deepEqual(input('confirm').history.map(({ user, assistant }) => [user, assistant]), [
        ['start', venueQuestion], ['confused', explanation], ['rules', rules], ['ambiguous', 'Which question did you mean?'],
      ]);
      const confirmedFacts = catalog.mock.calls[2].arguments[1];
      assert.equal(confirmedFacts.participantCount, 16);
      assert.deepEqual(confirmedFacts.venueConditions, { [gameId]: { [condition]: true } });

      const combined = await answer('combined');
      assert.match(combined, /These games fit[\s\S]+Play guide \/ Turns: “Show how to take turns\.”/);

      await answer('moved');
      assert.match(await answer('stale'), /current play area/);
      assert.equal(input('stale').venueRevision, input('moved').venueRevision + 1);
      assert.equal(input('stale').request.venueConditions, undefined);
      assert.equal(catalog.mock.callCount(), 4);

      await assert.rejects(send('catalog failure'));
      assert.equal(await answer('advice'), `Play guide / Turns: “${guide.recommendation}”`);
      assert.equal(input('advice').request.participantCount, 16);
      assert.ok(input('advice').history.every(({ user }) => user !== 'catalog failure'));

      assert.equal(await answer('guidance failure'), `${venueQuestion}\n\nProfessional guidance is unavailable right now.`);

      const holding = send('hold');
      await holdEntered.promise;
      assert.deepEqual(await send('overlap'), { status: 'busy' });
      releaseHold.resolve();
      assert.deepEqual(await holding, { status: 'answered', answer: 'Okay.' });
    } finally {
      releaseHold.resolve();
      await Promise.allSettled([main.terminate('Finished testing'), separate.terminate('Finished testing')]);
    }
  });
});
