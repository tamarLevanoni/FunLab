import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActivityRequest, GameReference } from '../src/server/agent/conversation-state';
import { interpretMessage } from '../src/server/agent/interpret-message';
import { resolveTurn } from '../src/server/agent/resolve-turn';
import { findGameIdeas, findGameRules } from '../src/server/services/catalog-service';
import type { Activity } from '../src/server/tools/catalog-schema';

test('short Hebrew turns keep the latest game order, group details and priorities', async (t) => {
  const group = '12 בני 8 בכיתה, 10 דקות, בלי ציוד';
  const priorities = 'בלי הדחות, עדיף עם תנועה';
  const rules = 'איך משחקים בראשון?';
  const correction = 'בעצם 16';
  const facts = { participantCount: { min: 12, max: 12 }, ageYears: { min: 8, max: 8 }, environment: 'classroom', availableMinutes: { min: null, max: 10 }, availableMaterials: [] };
  const objectives = [
    { description: 'Everyone keeps playing', priority: 'required', searchTerms: ['everyone plays'] },
    { description: 'Include movement', priority: 'preferred', searchTerms: ['movement'] },
  ];

  const mirrorMoves: Activity = {
    id: 'mirror-moves', name: 'Mirror Moves',
    instructions: 'In pairs, take turns leading a movement that your partner mirrors. Everyone plays until time is up.',
    tags: [], recommendedAge: null, participantCount: null, durationMinutes: null,
    materials: [], environments: null, constraints: null,
  };
  const wordChain: Activity = {
    ...mirrorMoves, id: 'word-chain', name: 'Word Chain',
    instructions: 'Sit in a circle and add a word in turn. Everyone plays until time is up.',
  };
  const recommend = { type: 'recommendGames', rankingQuery: null };
  const plans = new Map([
    [group, { updates: facts, intent: { ...recommend, objectives: [] } }],
    [priorities, { updates: {}, intent: { ...recommend, objectives } }],
    [rules, { updates: {}, intent: { type: 'gameRules', game: { activityId: mirrorMoves.id } } }],
    [correction, { updates: { participantCount: { min: 16, max: 16 } }, intent: { ...recommend, objectives } }],
  ]);

  const originalKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-key';
  t.after(() => {
    if (originalKey === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    else process.env.GOOGLE_GENERATIVE_AI_API_KEY = originalKey;
  });
  const modelInputs: { message: string; request: ActivityRequest; catalogReferences: { turn: number; games?: GameReference[] }[] }[] = [];
  const respond: typeof fetch = async (_url, options) => {
    const { contents } = JSON.parse(String(options?.body));
    const input = JSON.parse(contents.at(-1).parts[0].text);
    modelInputs.push(input);
    const plan = plans.get(input.message);
    assert.ok(plan, `Unexpected user message: ${input.message}`);
    return Response.json({
      candidates: [{
        content: { role: 'model', parts: [{ text: JSON.stringify(plan) }] },
        finishReason: 'STOP',
      }],
    });
  };
  t.mock.method(globalThis, 'fetch', respond);

  const search = t.mock.fn(async (request: ActivityRequest) => ({
    games: request.objectives?.length
      ? [{ activity: mirrorMoves }, { activity: wordChain, fitNotes: ['Include movement'] }]
      : [{ activity: wordChain }, { activity: mirrorMoves }],
  }));
  const lookupRules = t.mock.fn(async (game: Parameters<typeof findGameRules>[0]) =>
    'activityId' in game && game.activityId === mirrorMoves.id ? mirrorMoves : null);
  const dependencies = { interpretMessage, findGameIdeas: search, findGameRules: lookupRules, findGuidance: async () => [] };

  const first = await resolveTurn(group, dependencies);
  assert.deepEqual(first.state.history.at(-1)?.games?.map(({ id }) => id), [wordChain.id, mirrorMoves.id]);
  const refined = await resolveTurn(priorities, dependencies, first.state);
  assert.deepEqual(refined.state.history.at(-1)?.games?.map(({ id }) => id), [mirrorMoves.id, wordChain.id]);
  assert.match(refined.state.history.at(-1)?.assistant ?? '', /Include movement/);
  const explained = await resolveTurn(rules, dependencies, refined.state);
  assert.deepEqual(modelInputs[2].catalogReferences.at(-1), {
    turn: 2, games: [{ id: mirrorMoves.id, name: mirrorMoves.name }, { id: wordChain.id, name: wordChain.name }],
  });
  assert.deepEqual(lookupRules.mock.calls[0].arguments, [{ activityId: mirrorMoves.id }]);
  assert.ok(explained.state.history.at(-1)?.assistant.includes(mirrorMoves.instructions));

  const corrected = await resolveTurn(correction, dependencies, explained.state);
  assert.deepEqual(modelInputs[3].request, { ...facts, objectives });
  assert.equal(search.mock.callCount(), 3);
  const refinedRequest = search.mock.calls[1].arguments[0];
  assert.deepEqual(refinedRequest.objectives, objectives);
  assert.deepEqual(search.mock.calls[2].arguments[0], { ...refinedRequest, participantCount: { min: 16, max: 16 } });
  assert.match(corrected.state.history.at(-1)?.assistant ?? '', /Include movement/);
  assert.deepEqual(corrected.state.history.map(({ user }) => user), [group, priorities, rules, correction]);
});

test('an age-14 classroom request suggests games immediately and skips them after a correction', async (t) => {
  const original = 'game for age 14, just for fun in classroom';
  const recommend = { type: 'recommendGames', objectives: [], rankingQuery: null };
  const originalKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-key';
  t.after(() => {
    if (originalKey === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    else process.env.GOOGLE_GENERATIVE_AI_API_KEY = originalKey;
  });
  const respond: typeof fetch = async (_url, options) => {
    const { contents } = JSON.parse(String(options?.body));
    const { message } = JSON.parse(contents.at(-1).parts[0].text);
    const updates = message === original
      ? { ageYears: { min: 14, max: 14 }, environment: 'classroom' }
      : { participantCount: { min: 20, max: 20 } };
    const plan = { updates, intent: recommend };
    return Response.json({
      candidates: [{
        content: { role: 'model', parts: [{ text: JSON.stringify(plan) }] },
        finishReason: 'STOP',
      }],
    });
  };
  t.mock.method(globalThis, 'fetch', respond);
  const search = t.mock.fn(findGameIdeas);
  const dependencies = { interpretMessage, findGameIdeas: search, findGameRules, findGuidance: async () => [] };

  const first = await resolveTurn(original, dependencies);
  assert.equal(first.reply.games.length, 3);
  assert.ok(first.reply.games.some(({ fitNotes }) => fitNotes.some((note) => note.includes('group size'))));
  const shown = first.reply.games.map(({ id }) => id);

  const result = await resolveTurn('20 students', dependencies, first.state);
  assert.equal(result.reply.games.length, 3);
  assert.ok(result.reply.games.every(({ id }) => !shown.includes(id)));
  assert.deepEqual(search.mock.calls[1].arguments[2]?.excludeActivityIds, shown);
  assert.deepEqual(search.mock.calls[1].arguments[0].participantCount, { min: 20, max: 20 });
});
