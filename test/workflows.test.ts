import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { Connection, WorkflowClient } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import { conversationMessages, type ChatState, type TurnContext } from '../src/server/agent/conversation-state';
import { interpretMessage, turnPlanSchema, type TurnIntent, type TurnPlan } from '../src/server/agent/interpret-message';
import { resolveTurn } from '../src/server/agent/resolve-turn';
import { findGameIdeas, findGameRules } from '../src/server/temporal/activities';
import { buildTurnReplyUpdate, conversationWorkflowType, type TurnResult, type TurnSubmission } from '../src/server/temporal/turn-contract';

test('Gemini receives the exact earlier messages, current facts and numbered catalog references', () => {
  const venueQuestions = { venueRevision: 1, requirements: [{ games: [{ id: 'game', name: 'Game' }], condition: 'four corners' }] };
  const messages = conversationMessages({
    message: 'Yes, and four more joined.', request: { participantCount: { min: 12, max: 12 } }, venueRevision: 1,
    history: [
      { user: 'Can we play it with 12?', assistant: 'Do you have four corners?', venueQuestions },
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
    message: 'Yes, and four more joined.', request: { participantCount: { min: 12, max: 12 } }, venueRevision: 1,
    catalogReferences: [{ turn: 1, venueQuestions }],
  });
});

const emptyPlan = { updates: {}, venueConfirmations: [] };
const recommend = { type: 'recommendGames', objectives: [], rankingQuery: null } satisfies TurnIntent;

test('each intent has its own fields and guidance can accompany a catalog request', () => {
  const rankingQuery = 'What game mechanics support cooperation?';
  const guidanceQuery = 'How can children choose a turn?';
  for (const intent of [
    { type: 'reply', text: 'Which group will play?' },
    { type: 'explainSearch' },
    recommend,
    { ...recommend, rankingQuery, guidanceQuery },
    { type: 'gameRules', game: { name: 'Four Corners' }, guidanceQuery },
    { type: 'gameRules', game: null, guidanceQuery },
    { type: 'guidance', query: guidanceQuery },
  ]) {
    assert.ok(turnPlanSchema.safeParse({ ...emptyPlan, intent }).success);
  }
  for (const intent of [
    undefined,
    [recommend, { type: 'guidance', query: guidanceQuery }],
    { type: 'reply', text: ' ' },
    { type: 'reply', text: 'Hello', guidanceQuery },
    { type: 'recommendGames', objectives: [] },
    { ...recommend, objectives: [{ description: 'Say names', priority: 'required', searchTerms: ['name'] }] },
    { type: 'gameRules' },
    { type: 'gameRules', game: { name: 'Four Corners', activityId: 'playworks-four-corners' } },
  ]) {
    assert.equal(turnPlanSchema.safeParse({ ...emptyPlan, intent }).success, false);
  }
});

function mockGeminiPlan(t: TestContext, modelPlan: unknown) {
  const originalKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-key';
  t.after(() => {
    if (originalKey === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    else process.env.GOOGLE_GENERATIVE_AI_API_KEY = originalKey;
  });
  return t.mock.method(globalThis, 'fetch', async () => Response.json({
    candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(modelPlan) }] }, finishReason: 'STOP' }],
  }));
}

test('a priority-only turn makes the stored time required and preserves other preferences', async (t) => {
  const fetchMock = mockGeminiPlan(t, { ...emptyPlan, updates: { priorities: { availableMinutes: 'required' } }, intent: recommend });
  const request: TurnContext['request'] = {
    availableMinutes: { min: null, max: 10 }, environment: 'classroom', preferredFields: ['availableMinutes', 'environment'],
  };
  const plan = await interpretMessage({ request, message: 'The time limit is strict.', venueRevision: 0, history: [] });
  assert.deepEqual(plan.intent, recommend);
  const [, options] = fetchMock.mock.calls[0].arguments;
  assert.ok(options);
  const { generationConfig: { responseJsonSchema } } = JSON.parse(String(options.body));
  const { oneOf, anyOf } = responseJsonSchema.properties.intent;
  const variants: Array<{ properties: { type: { enum: string[] } } }> = oneOf ?? anyOf;
  assert.deepEqual(variants.map(({ properties }) => properties.type.enum[0]), ['reply', 'explainSearch', 'recommendGames', 'gameRules', 'guidance']);
  assert.deepEqual(plan.updates, { preferredFields: ['environment'] });
  assert.deepEqual({ ...request, ...plan.updates }, {
    availableMinutes: { min: null, max: 10 }, environment: 'classroom', preferredFields: ['environment'],
  });
});

test('withdrawing a group fact removes it from the catalog request and keeps the earlier messages', async (t) => {
  const original = 'Around 12 eight-year-olds, 10 minutes, with cones.';
  const confirmed = 'Yes, the room has four distinct corners.';
  const message = 'The number and the corners are uncertain now, and we have no equipment.';
  const game = { id: 'playworks-four-corners', name: 'Four Corners' };
  const condition = 'four identifiable corners';
  const previous: ChatState = {
    request: {
      participantCount: { min: 12, max: 12 },
      ageYears: { min: 8, max: 8 },
      availableMinutes: { min: null, max: 10 },
      availableMaterials: ['cones'],
      preferredFields: ['participantCount', 'availableMinutes'],
      venueConditions: { [game.id]: { [condition]: true } },
    },
    history: [
      { user: original, assistant: 'Are there four distinct corners?', venueQuestions: {
        venueRevision: 1, requirements: [{ games: [game], condition }],
      } },
      { user: confirmed, assistant: 'You can play Four Corners.' },
    ],
    venueRevision: 1,
  };
  mockGeminiPlan(t, {
    intent: recommend,
    updates: { withdrawnFacts: ['participantCount'], availableMaterials: [] },
    venueConfirmations: [{ questionTurn: 1, questionNumber: 1, met: null }],
  });
  const lookup = t.mock.fn(async (_request: TurnContext['request']) => ({ games: [] }));
  const { state } = await resolveTurn(message, {
    interpretMessage, findGameIdeas: lookup, findGameRules, findGuidance: async () => [],
  }, previous);

  const checked = lookup.mock.calls[0].arguments[0];
  assert.equal(Object.hasOwn(checked, 'participantCount'), false);
  assert.equal(Object.hasOwn(state.request, 'participantCount'), false);
  assert.deepEqual(state.request.ageYears, { min: 8, max: 8 });
  assert.deepEqual(state.request.availableMinutes, { min: null, max: 10 });
  assert.deepEqual(state.request.availableMaterials, []);
  assert.deepEqual(state.request.preferredFields, ['availableMinutes']);
  assert.equal(checked.venueConditions?.[game.id], undefined);
  assert.equal(state.request.venueConditions?.[game.id], undefined);
  assert.deepEqual(state.history.map(({ user }) => user), [original, confirmed, message]);
  assert.deepEqual(previous.request.participantCount, { min: 12, max: 12 });
});

test('short follow-ups retain context, and mixed questions preserve each available answer', { timeout: 120_000 }, async (t) => {
  const address = process.env.TEMPORAL_ADDRESS;
  const connection = await Connection.connect({ address });
  t.after(() => connection.close());
  const nativeConnection = await NativeConnection.connect({ address });
  t.after(() => nativeConnection.close());

  const initial = 'Four Corners, 12 בני 8 בכיתה, 10 דקות';
  const confused = 'מה לבדוק?';
  const rulesOnly = 'איך משחקים ב־Four Corners?';
  const confirm = 'כן, ועכשיו 16';
  const correction = 'האם Four Corners מתאים גם ל־14?';
  const mixed = 'איך משחקים בראשון, ואיך משלבים ילדים ביישנים?';
  const gameId = 'playworks-four-corners';
  const condition = 'four identifiable corners';
  const explanation = 'Point to four separate corners the children can identify. Can they tell them apart?';
  const venueQuestion = 'Can the play area meet this requirement? four identifiable corners';
  const guide = {
    id: 'tip', guideId: 'guide', guideTitle: 'Play guide', sourcePath: 'guides/guide.md', headingPath: ['Joining In'],
    startLine: 1, endLine: 1, text: 'Invite children to watch a demonstration first.', recommendation: 'Invite children to watch a demonstration first.',
  };
  const guideAnswer = 'Play guide / Joining In: “Invite children to watch a demonstration first.”';
  const aboutJoining = 'Include shy children in the game';
  const plans: Record<string, TurnPlan> = {
    [initial]: { ...emptyPlan, intent: recommend, updates: {
      name: 'Four Corners', environment: 'classroom', participantCount: { min: 12, max: 12 }, ageYears: { min: 8, max: 8 }, availableMinutes: { min: null, max: 10 },
    } },
    [confused]: { ...emptyPlan, intent: { type: 'reply', text: explanation } },
    [rulesOnly]: { ...emptyPlan, intent: { type: 'gameRules', game: { name: 'Four Corners' } } },
    [confirm]: { ...emptyPlan, intent: recommend, updates: { participantCount: { min: 16, max: 16 } }, venueConfirmations: [{ questionTurn: 1, questionNumber: 1, met: true }] },
    [correction]: { ...emptyPlan, intent: recommend, updates: { name: 'Four Corners', participantCount: { min: 14, max: 14 } } },
    [mixed]: { ...emptyPlan, intent: { type: 'gameRules', game: { activityId: gameId }, guidanceQuery: aboutJoining } },
    'איך משחקים בו, ואיך עוזרים למשתתף חדש?': { ...emptyPlan, intent: { type: 'gameRules', game: null, guidanceQuery: 'Help a newcomer join' } },
    'איך משחקים בשלישי, ואיך מסבירים לילד חדש?': {
      ...emptyPlan, intent: { type: 'gameRules', game: { activityId: 'not-in-the-history' }, guidanceQuery: 'Explain joining to a new child' },
    },
    'מה החוקים של Octopus, ואיך משלבים ילדים ביישנים?': {
      ...emptyPlan, intent: { type: 'gameRules', game: { name: 'Octopus' }, guidanceQuery: 'Help shy children join' },
    },
    'עברנו לכיתה אחרת': { ...emptyPlan, updates: { venueChanged: true }, intent: { type: 'reply', text: 'We are considering the new classroom.' } },
    'כן לשאלה על הכיתה הקודמת': { ...emptyPlan, intent: recommend, venueConfirmations: [{ questionTurn: 1, questionNumber: 1, met: true }] },
    'בעצם 88': { ...emptyPlan, intent: recommend, updates: { participantCount: { min: 88, max: 88 } } },
    'איך מלמדים לחכות לתור?': { ...emptyPlan, intent: { type: 'guidance', query: 'taking turns' } },
    'מה החוקים של Four Corners, ואיך מנחים?': {
      ...emptyPlan, intent: { type: 'gameRules', game: { name: 'Four Corners' }, guidanceQuery: 'offline' },
    },
    'רק רגע': { ...emptyPlan, intent: { type: 'reply', text: 'Okay.' } },
    'שלום': { ...emptyPlan, intent: { type: 'reply', text: 'שלום!' } },
  };

  const holdEntered = Promise.withResolvers<void>();
  const releaseHold = Promise.withResolvers<void>();
  const rulesEntered = Promise.withResolvers<void>();
  const guidanceEntered = Promise.withResolvers<void>();
  const interpret = t.mock.fn(async (context: TurnContext) => {
    if (context.message === 'רק רגע') {
      holdEntered.resolve();
      await releaseHold.promise;
    }
    const plan = plans[context.message];
    assert.ok(plan, `Unexpected test turn: ${context.message}`);
    return plan;
  });
  const ideas = t.mock.fn(async (...args: Parameters<typeof findGameIdeas>) => {
    if (args[0].participantCount?.min === 88) throw new Error('Catalog unavailable');
    return findGameIdeas(...args);
  });
  const rules = t.mock.fn(async (game: Parameters<typeof findGameRules>[0]) => {
    if ('activityId' in game) {
      rulesEntered.resolve();
      await guidanceEntered.promise;
    } else if (game.name === 'Octopus') {
      throw new Error('Catalog unavailable');
    }
    return findGameRules(game);
  });
  const retrieve = t.mock.fn(async (query: string) => {
    if (query === aboutJoining) {
      guidanceEntered.resolve();
      await rulesEntered.promise;
    }
    if (query === 'offline') throw new Error('Guides unavailable');
    return [guide];
  });

  const taskQueue = `funlab-workflow-test-${randomUUID()}`;
  const worker = await Worker.create({
    connection: nativeConnection, taskQueue, workflowsPath: require.resolve('../src/server/temporal/workflows'),
    activities: { interpretMessage: interpret, findGameIdeas: ideas, findGameRules: rules, findGuidance: retrieve },
  });
  const client = new WorkflowClient({ connection });
  const start = () => client.start(conversationWorkflowType, { taskQueue, workflowId: randomUUID(), workflowExecutionTimeout: '90 seconds' });

  await worker.runUntil(async () => {
    const main = await start();
    const separate = await start();
    const send = (message: string, handle = main) =>
      handle.executeUpdate<TurnResult, [TurnSubmission]>(buildTurnReplyUpdate, { args: [{ turnId: randomUUID(), message }] });
    const reply = async (message: string, handle = main) => {
      const result = await send(message, handle);
      assert.equal(result.status, 'answered');
      return result.reply;
    };
    const answer = async (message: string, handle = main) => (await reply(message, handle)).answer;
    const input = (message: string) => {
      const call = interpret.mock.calls.find(({ arguments: [context] }) => context.message === message);
      assert.ok(call, `Missing model input for ${message}`);
      return call.arguments[0];
    };

    try {
      assert.deepEqual(await reply(initial), { answer: venueQuestion, games: [] });
      assert.equal(await answer(confused), explanation);
      assert.equal(ideas.mock.callCount(), 1);
      assert.equal(retrieve.mock.callCount(), 0);
      const rulesReply = await reply(rulesOnly);
      assert.equal(rulesReply.answer, '');
      assert.equal(rulesReply.games[0]?.name, 'Four Corners');
      assert.match(rulesReply.games[0].instructions, /four corners/i);
      assert.equal(rulesReply.games[0].showInstructions, true);
      assert.equal(await answer('שלום', separate), 'שלום!');
      assert.deepEqual(input('שלום').history, []);

      const matchSubmission = { turnId: randomUUID(), message: confirm };
      const match = await main.executeUpdate<TurnResult, [TurnSubmission]>(buildTurnReplyUpdate, { args: [matchSubmission] });
      assert.equal(match.status, 'answered');
      assert.equal(match.reply.answer, 'These games fit the details you provided.');
      assert.deepEqual(match.reply.games, [{ ...rulesReply.games[0], showInstructions: false }]);
      assert.deepEqual(match.reply.games[0].durationMinutes, { min: 5, max: 10 });
      assert.deepEqual(match.reply.games[0].participantCount, { min: 5, max: 60 });
      assert.deepEqual(match.reply.games[0].materials, []);
      assert.deepEqual(match.reply.games[0].constraints, [condition]);
      assert.deepEqual(await main.executeUpdate<TurnResult, [TurnSubmission]>(buildTurnReplyUpdate, { args: [matchSubmission] }), match);
      assert.equal(ideas.mock.callCount(), 2);
      assert.deepEqual(input(confirm).history.map(({ user, assistant }) => [user, assistant]), [
        [initial, venueQuestion], [confused, explanation], [rulesOnly, `Four Corners\n${rulesReply.games[0].instructions}`],
      ]);
      const confirmedFacts = ideas.mock.calls[1].arguments[0];
      assert.deepEqual(confirmedFacts.participantCount, { min: 16, max: 16 });
      assert.deepEqual(confirmedFacts.venueConditions, { [gameId]: { [condition]: true } });

      assert.deepEqual(await reply(correction), match.reply);
      assert.deepEqual(ideas.mock.calls[2].arguments[0], { ...confirmedFacts, participantCount: { min: 14, max: 14 } });
      assert.deepEqual(await reply(mixed), { answer: guideAnswer, games: rulesReply.games });
      assert.deepEqual(rules.mock.calls[1].arguments, [{ activityId: gameId }]);
      assert.deepEqual(retrieve.mock.calls.map(({ arguments: args }) => args), [[aboutJoining]]);

      const clarifyGame = `Which game would you like the rules for?\n\n${guideAnswer}`;
      assert.equal(await answer('איך משחקים בו, ואיך עוזרים למשתתף חדש?'), clarifyGame);
      assert.equal(await answer('איך משחקים בשלישי, ואיך מסבירים לילד חדש?'), clarifyGame);
      assert.equal(rules.mock.callCount(), 2);
      assert.equal(await answer('מה החוקים של Octopus, ואיך משלבים ילדים ביישנים?'),
        `The activity catalog is unavailable right now.\n\n${guideAnswer}`);
      assert.deepEqual(await reply('מה החוקים של Four Corners, ואיך מנחים?'), {
        answer: 'Professional guidance is unavailable right now.', games: rulesReply.games,
      });

      await answer('עברנו לכיתה אחרת');
      assert.match(await answer('כן לשאלה על הכיתה הקודמת'), /current play area/);
      assert.equal(input('כן לשאלה על הכיתה הקודמת').venueRevision, 2);
      assert.equal(input('כן לשאלה על הכיתה הקודמת').request.venueConditions, undefined);
      assert.equal(ideas.mock.callCount(), 3);

      await assert.rejects(send('בעצם 88'));
      assert.equal(await answer('איך מלמדים לחכות לתור?'), guideAnswer);
      assert.deepEqual(input('איך מלמדים לחכות לתור?').request.participantCount, { min: 14, max: 14 });
      assert.ok(input('איך מלמדים לחכות לתור?').history.every(({ user }) => user !== 'בעצם 88'));

      const holding = send('רק רגע');
      await holdEntered.promise;
      assert.deepEqual(await send('overlap'), { status: 'busy' });
      releaseHold.resolve();
      assert.deepEqual(await holding, { status: 'answered', reply: { answer: 'Okay.', games: [] } });
    } finally {
      releaseHold.resolve();
      await Promise.allSettled([main.terminate('Finished testing'), separate.terminate('Finished testing')]);
    }
  });
});
