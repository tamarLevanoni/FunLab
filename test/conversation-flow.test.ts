import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import type { ActivityRequest, GameReference } from '../src/server/agent/conversation-state';
import { interpretMessage } from '../src/server/agent/interpret-message';
import { resolveTurn } from '../src/server/agent/resolve-turn';
import type { findGuidance } from '../src/server/rag/guidance-index';
import { findGameIdeas } from '../src/server/services/catalog-service';
import type { Activity } from '../src/server/tools/catalog-schema';
import { findGameRules } from '../src/server/tools/catalog-tools';

const originalKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
beforeEach(() => { process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-key'; });
afterEach(() => {
  if (originalKey === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  else process.env.GOOGLE_GENERATIVE_AI_API_KEY = originalKey;
});

const guideExcerpt = {
  id: 'play-guide/1', guideId: 'play-guide', guideTitle: 'Play Guide', sourcePath: 'guides/play-guide.md',
  headingPath: ['Group play'], startLine: 2, endLine: 2, text: 'Start with a partner.',
  excerpt: 'Start with a partner.', sourceUrl: 'https://example.com/play-guide',
};

test('short turns keep the latest game order, group details and priorities', async (t) => {
  const group = '12 eight-year-olds in a classroom, 10 minutes, no equipment';
  const priorities = 'No elimination, preferably with movement. How can I include shy children?';
  const rules = 'How do we play the first one?';
  const correction = 'Actually, 16';
  const rankingQuery = 'What format helps shy children join in?';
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
  const call = (name: string, args: object) => ({ functionCall: { name, args } });
  const plans = new Map([
    [group, [call('updateGroup', facts), call('recommendGames', { objectives: [] })]],
    [priorities, [call('recommendGames', { objectives, rankingQuery }), call('findGuidance', { query: 'How can I include shy children?' })]],
    [rules, [call('getGameRules', { game: { activityId: mirrorMoves.id } })]],
    [correction, [call('updateGroup', { participantCount: { min: 16, max: 16 } }), call('recommendGames', { objectives })]],
  ]);

  const modelInputs: { message: string; request: ActivityRequest; catalogReferences: { turn: number; games?: GameReference[] }[] }[] = [];
  const respond: typeof fetch = async (_url, options) => {
    const { contents } = JSON.parse(String(options?.body));
    const input = JSON.parse(contents.at(-1).parts[0].text);
    modelInputs.push(input);
    const plan = plans.get(input.message);
    assert.ok(plan, `Unexpected user message: ${input.message}`);
    return Response.json({
      candidates: [{
        content: { role: 'model', parts: plan },
        finishReason: 'STOP',
      }],
    });
  };
  t.mock.method(globalThis, 'fetch', respond);

  const search = t.mock.fn(async (request: ActivityRequest, _options?: Parameters<typeof findGameIdeas>[1]) => ({
    games: request.objectives?.length
      ? [{ activity: mirrorMoves, fitNotes: [] }, { activity: wordChain, fitNotes: ['Include movement'] }]
      : [{ activity: wordChain, fitNotes: [] }, { activity: mirrorMoves, fitNotes: [] }],
  }));
  const lookupRules = t.mock.fn(async (game: Parameters<typeof findGameRules>[0]) =>
    'activityId' in game && game.activityId === mirrorMoves.id ? mirrorMoves : null);
  const guidanceSearch = t.mock.fn<typeof findGuidance>(async () => [guideExcerpt]);
  const dependencies = { interpretMessage, findGameIdeas: search, findGameRules: lookupRules, findGuidance: guidanceSearch };

  const first = await resolveTurn(group, dependencies);
  assert.deepEqual(first.state.history.at(-1)?.games?.map(({ id }) => id), [wordChain.id, mirrorMoves.id]);
  const refined = await resolveTurn(priorities, dependencies, first.state);
  assert.deepEqual(refined.state.history.at(-1)?.games?.map(({ id }) => id), [mirrorMoves.id, wordChain.id]);
  assert.match(refined.state.history.at(-1)?.assistant ?? '', /Include movement/);
  assert.deepEqual(guidanceSearch.mock.calls.map(({ arguments: args }) => args), [
    [rankingQuery, { forRanking: true }], ['How can I include shy children?'],
  ]);
  assert.deepEqual(search.mock.calls[1].arguments[1]?.guideMatches, [guideExcerpt]);
  assert.equal(refined.reply.guidance[0]?.excerpt, guideExcerpt.excerpt);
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
  const respond: typeof fetch = async (_url, options) => {
    const { contents } = JSON.parse(String(options?.body));
    const { message } = JSON.parse(contents.at(-1).parts[0].text);
    const updates = message === original
      ? { ageYears: { min: 14, max: 14 }, environment: 'classroom' }
      : { participantCount: { min: 20, max: 20 } };
    return Response.json({
      candidates: [{
        content: { role: 'model', parts: [
          { functionCall: { name: 'updateGroup', args: updates } },
          { functionCall: { name: 'recommendGames', args: { objectives: [] } } },
        ] },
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
  assert.deepEqual(search.mock.calls[1].arguments[1]?.excludeActivityIds, shown);
  assert.deepEqual(search.mock.calls[1].arguments[0].participantCount, { min: 20, max: 20 });
});

test('repeated lookups run once and the reply keeps explicit rules within three cards', async (t) => {
  const query = 'How can all children join in?';
  const name = 'Four Corners';
  const candidates = (await findGameIdeas({})).games;
  assert.equal(candidates.length, 3);
  assert.ok(candidates.every(({ activity }) => activity.name !== name));
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    candidates: [{ content: { role: 'model', parts: [
      { functionCall: { name: 'recommendGames', args: { objectives: [], rankingQuery: query } } },
      { functionCall: { name: 'recommendGames', args: { objectives: [], name } } },
      { functionCall: { name: 'findGuidance', args: { query } } },
      { functionCall: { name: 'findGuidance', args: { query } } },
      { functionCall: { name: 'getGameRules', args: { game: { name } } } },
    ] }, finishReason: 'STOP' }],
  }));
  const search = t.mock.fn(findGameIdeas);
  const guidanceSearch = t.mock.fn<typeof findGuidance>(async () => [guideExcerpt]);
  const { reply, state } = await resolveTurn('Suggest games and explain Four Corners', {
    interpretMessage, findGameIdeas: search, findGameRules, findGuidance: guidanceSearch,
  });

  assert.equal(search.mock.callCount(), 1);
  assert.deepEqual(guidanceSearch.mock.calls.map(({ arguments: args }) => args), [[query, { forRanking: true }]]);
  assert.equal(reply.games.length, 3);
  assert.equal(reply.games[0].name, name);
  assert.equal(reply.games[0].showInstructions, true);
  assert.deepEqual(state.history[0].recommendedGameIds, reply.games.slice(1).map(({ id }) => id));
  assert.deepEqual(reply.guidance, [{ excerpt: guideExcerpt.excerpt, sourceTitle: guideExcerpt.guideTitle, sourceUrl: guideExcerpt.sourceUrl }]);
});

test('rules stay available when the guidance lookup fails', async () => {
  const name = 'Four Corners';
  const { reply } = await resolveTurn('How do we play Four Corners and help everyone join?', {
    interpretMessage: async ({ request }) => ({ request, text: '', toolCalls: [
      { toolName: 'getGameRules', input: { game: { name } } },
      { toolName: 'findGuidance', input: { query: 'How can everyone join?' } },
    ] }),
    findGameIdeas,
    findGameRules,
    findGuidance: async () => { throw new Error('Guidance index unavailable'); },
  });
  assert.equal(reply.games[0]?.name, name);
  assert.equal(reply.games[0]?.showInstructions, true);
  assert.equal(reply.answer, 'Professional guidance is unavailable right now.');
  assert.deepEqual(reply.guidance, []);
});
