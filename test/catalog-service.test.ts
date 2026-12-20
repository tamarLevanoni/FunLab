import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ActivityRequest } from '../src/server/agent/conversation-state';
import { formatSourcedReply } from '../src/server/agent/format-answer';
import { resolveTurn } from '../src/server/agent/resolve-turn';
import { withCatalogClient } from '../src/server/mcp/catalog-mcp';
import { findGameIdeas, findGameRules, reviewRankedCandidates } from '../src/server/services/catalog-service';
import { activitySchema, candidateOutput, checkInput, checkOutput, type Activity } from '../src/server/tools/catalog-schema';

const requiredObjective = { description: 'Players take turns.', priority: 'required' as const, searchTerms: ['take turns'] };
const guideObjective = { description: 'Pair work.', priority: 'preferred' as const, searchTerms: ['partner'] };
const turnRule = 'Players take turns choosing a movement.';
const partnerRule = 'Face your partner.';
type Candidate = Parameters<typeof reviewRankedCandidates>[0][number];

function game(position: number, instructions: string): Candidate {
  const activity: Activity = {
    id: `game-${position}`, name: `Game ${position}`, instructions, tags: [], recommendedAge: null,
    participantCount: null, durationMinutes: null, materials: [], environments: null, constraints: null,
  };
  return { activity, fitNotes: [] };
}

function matchRules(games: ReturnType<typeof game>[], withGuide: boolean) {
  return games.flatMap(({ activity }, index) => [
    ...(activity.instructions.includes(turnRule) ? [{ gameNumber: index + 1, objectiveNumber: 1, status: 'supported' as const }] : []),
    ...(withGuide && activity.instructions.includes(partnerRule) ? [{ gameNumber: index + 1, objectiveNumber: 2, status: 'supported' as const }] : []),
  ]);
}

const baseline = Array.from({ length: 20 }, (_, index) => game(index + 1, turnRule));

test('missing guide evidence is shown only when there is nothing else to show', () => {
  const suggested = formatSourcedReply({
    type: 'recommendations',
    result: { games: [{ activity: game(1, turnRule).activity, fitNotes: ['Check the player range.'] }], guidance: 'insufficient' },
  }, undefined);
  assert.equal(suggested.answer, 'These games look like a good fit.');
  assert.deepEqual(suggested.games[0]?.fitNotes, ['Check the player range.']);

  const rules = formatSourcedReply({ type: 'rules', game: game(1, turnRule).activity }, 'insufficient');
  assert.equal(rules.answer, '');
  assert.equal(rules.games[0]?.instructions, turnRule);

  const standalone = formatSourcedReply(undefined, 'insufficient');
  assert.equal(standalone.answer, 'I couldn’t find a supported answer in the available guides.');

  const guide = {
    action: 'Ask each player to listen until their partner finishes.',
    guideTitle: 'Play guide', sourceUrl: 'https://example.com/guide', recommendation: 'Let the speaker finish.',
  };
  const mixed = formatSourcedReply({ type: 'recommendations', result: { games: [], guidance: 'unavailable' } }, guide);
  assert.equal(mixed.answer, 'I couldn’t verify a match in the catalog.');
  assert.deepEqual(mixed.guidance, [{ action: guide.action, sourceTitle: guide.guideTitle, sourceUrl: guide.sourceUrl }]);
});

function mockObjectiveReview(
  t: TestContext,
  review: (games: { gameNumber: number; name: string; rules: string }[]) => { gameNumber: number; objectiveNumber: number; status: 'supported' | 'conflicting' }[],
) {
  const originalKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-key';
  t.after(() => {
    if (originalKey === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    else process.env.GOOGLE_GENERATIVE_AI_API_KEY = originalKey;
  });
  const respond: typeof fetch = async (_url, options) => {
    const { contents } = JSON.parse(String(options?.body));
    const { games } = JSON.parse(contents[0].parts[0].text);
    return Response.json({
      candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify({ assessments: review(games) }) }] }, finishReason: 'STOP' }],
    });
  };
  return t.mock.method(globalThis, 'fetch', respond);
}

test('a classroom search shows games and their space requirements without waiting for confirmation', async () => {
  const first = await resolveTurn('12 eight-year-olds in a classroom, 10 minutes, no equipment', {
    interpretMessage: async () => ({
      intent: { type: 'recommendGames', objectives: [], rankingQuery: null },
      updates: {
        ageYears: { min: 8, max: 8 }, participantCount: { min: 12, max: 12 },
        environment: 'classroom', availableMinutes: { min: null, max: 10 }, availableMaterials: [],
      },
    }),
    findGameIdeas, findGameRules, findGuidance: async () => [],
  });
  assert.equal(first.reply.games.length, 3);
  assert.equal(first.reply.games[0]?.name, 'Four Corners');
  assert.deepEqual(first.reply.games[0]?.constraints, ['four identifiable corners']);
  assert.match(first.state.history[0]?.assistant ?? '', /Space requirements: four identifiable corners/);
});

test('open searches skip cards previously suggested, while direct rules can repeat them', async (t) => {
  const birdsId = 'draper-4-birds-fly';
  const kaleidoscopeId = 'bancroft-122-kaleidoscope';
  const intent = { type: 'recommendGames' as const, objectives: [], rankingQuery: null };
  const lookup = t.mock.fn(findGameIdeas);
  const dependencies = { findGameIdeas: lookup, findGameRules, findGuidance: async () => [] };
  const first = await resolveTurn('Can we play Birds Fly?', {
    ...dependencies,
    interpretMessage: async () => ({ intent: { ...intent, name: 'Birds Fly' }, updates: {} }),
  });
  assert.deepEqual(first.reply.games.map(({ id }) => id), [birdsId]);

  const rules = await resolveTurn('Show me the rules for Birds Fly', {
    ...dependencies,
    interpretMessage: async () => ({ intent: { type: 'gameRules', game: { activityId: birdsId } }, updates: {} }),
  }, first.state);
  assert.equal(rules.reply.games[0]?.id, birdsId);
  const otherRules = await resolveTurn('How do we play Kaleidoscope?', {
    ...dependencies,
    interpretMessage: async () => ({ intent: { type: 'gameRules', game: { name: 'Kaleidoscope' } }, updates: {} }),
  }, rules.state);
  assert.equal(otherRules.reply.games[0]?.id, kaleidoscopeId);

  const openSearch = { ...dependencies, interpretMessage: async () => ({ intent, updates: {} }) };
  const next = await resolveTurn('More games', openSearch, otherRules.state);
  const proposed = next.reply.games.map(({ id }) => id);
  assert.equal(proposed.length, 3);
  assert.deepEqual(lookup.mock.calls[1].arguments[2]?.excludeActivityIds, [birdsId]);
  assert.ok(!proposed.includes(birdsId));

  const more = await resolveTurn('Another game', openSearch, next.state);
  assert.deepEqual(lookup.mock.calls[2].arguments[2]?.excludeActivityIds, [birdsId, ...proposed]);
  assert.equal(more.reply.games.length, 3);
  assert.ok(more.reply.games.every(({ id }) => id !== birdsId && !proposed.includes(id)));
});

test('a named fit check accepts time in the documented range and explains a mismatch', async () => {
  async function reply(message: string, facts: Pick<ActivityRequest, 'participantCount' | 'availableMinutes'>) {
    const { state } = await resolveTurn(message, {
      interpretMessage: async () => ({
        updates: facts,
        intent: { type: 'recommendGames', name: 'Four Corners', objectives: [], rankingQuery: null },
      }),
      findGameIdeas, findGameRules, findGuidance: async () => [],
    });
    return state.history.at(-1)?.assistant ?? '';
  }

  const tooShort = await reply('Four Corners for 12 kids in 4 minutes?', { participantCount: { min: 12, max: 12 }, availableMinutes: { min: null, max: 4 } });
  assert.match(tooShort, /^Four Corners\. .*at least 5 minutes/);
  const withinRange = await reply('Would 8 minutes be enough for Four Corners?', { participantCount: { min: 12, max: 12 }, availableMinutes: { min: null, max: 8 } });
  assert.match(withinRange, /^These games look like a good fit[\s\S]+Four Corners/);
  const overlapping = await reply('Four Corners for 10 to 14 kids in 8 to 12 minutes?', {
    participantCount: { min: 10, max: 14 }, availableMinutes: { min: 8, max: 12 },
  });
  assert.match(overlapping, /^These games look like a good fit[\s\S]+Four Corners/);
  const tooLong = await reply('Can Four Corners last at least 11 minutes?', {
    participantCount: { min: 10, max: 14 }, availableMinutes: { min: 11, max: null },
  });
  assert.match(tooLong, /^Four Corners\. .*at most 10 minutes/);
  const needsCount = await reply('Can we play Four Corners in 10 minutes?', { availableMinutes: { min: null, max: 10 } });
  assert.match(needsCount, /Four Corners[\s\S]+Check that your group size fits the player range/);
});

test('recommendations must cover the whole age and headcount range, including games sourced by grade', async () => {
  const bologna = { name: 'Wee Bologna Man', participantCount: { min: 3, max: 3 } };
  const mixedAges = await findGameIdeas({ ...bologna, ageYears: { min: 4, max: 8 } });
  assert.equal(mixedAges.games.length, 0);
  assert.match(JSON.stringify(mixedAges.namedGameIssue), /4 is below the documented age minimum of 7/);
  assert.equal((await findGameIdeas({ ...bologna, ageYears: { min: 7, max: 8 } })).games[0]?.activity.name, bologna.name);

  const fourCorners = await findGameIdeas({
    name: 'Four Corners', ageYears: { min: 8, max: 11 }, participantCount: { min: 12, max: 16 },
  });
  assert.match(JSON.stringify(fourCorners.namedGameIssue), /11 exceeds the documented age maximum of 10/);

  const superstar = { name: 'Superstar', participantCount: { min: 6, max: 30 } };
  const inRange = await findGameIdeas({ ...superstar, ageYears: { min: 7, max: 11 } });
  assert.equal(inRange.games[0]?.activity.name, superstar.name);
  assert.deepEqual(inRange.games[0]?.activity.recommendedAge, { min: 7, max: null });
  const belowRange = await findGameIdeas({ ...superstar, ageYears: { min: 5, max: 11 } });
  assert.match(JSON.stringify(belowRange.namedGameIssue), /5 is below the documented age minimum of 7/);
  const preferred = await findGameIdeas({
    ...superstar, ageYears: { min: 5, max: 11 }, preferredFields: ['ageYears'],
  });
  assert.equal(preferred.games[0]?.activity.name, superstar.name);
  assert.match(preferred.games[0]?.fitNotes?.join(' ') ?? '', /5 is below the documented age minimum of 7/);

  const olderThanSixthGrade = await findGameIdeas({
    name: 'Freeze Tag', ageYears: { min: 13, max: 13 },
  });
  assert.match(JSON.stringify(olderThanSixthGrade.namedGameIssue), /13 exceeds the documented age maximum of 12/);
  const largerGroup = await findGameIdeas({ ...superstar, participantCount: { min: 12, max: 31 } });
  assert.match(JSON.stringify(largerGroup.namedGameIssue), /31 exceeds the documented group size maximum of 30/);
});

test('a named game remains available if a hard objective is uncertain and is rejected if its rules conflict', async (t) => {
  let conflicting = false;
  mockObjectiveReview(t, () => conflicting
    ? [{ gameNumber: 1, objectiveNumber: 1, status: 'conflicting' }]
    : []);
  const request = {
    name: 'Four Corners', participantCount: { min: 12, max: 12 },
    objectives: [{ ...requiredObjective, description: 'Everyone keeps playing' }],
  };
  const uncertain = await findGameIdeas(request);
  assert.equal(uncertain.games[0]?.activity.name, request.name);
  assert.deepEqual(uncertain.games[0]?.fitNotes, ['Check whether it supports: Everyone keeps playing']);
  conflicting = true;
  const rejected = await findGameIdeas(request);
  assert.deepEqual(rejected.games, []);
  assert.equal(rejected.namedGameIssue?.type, 'objectiveFit');
});

test('an open search accepts a semantic match without a rule excerpt', async (t) => {
  const evidence = 'The next player names another detail to fit into the same picture.';
  const review = mockObjectiveReview(t, (games) => {
    assert.equal(games.length, 20);
    const similar = games.find(({ name }) => name === 'Pictures to Order');
    assert.ok(similar, 'The game should reach rule review through the requested search terms');
    assert.ok(similar.rules.includes(evidence));
    return [{ gameNumber: similar.gameNumber, objectiveNumber: 1, status: 'supported' as const }];
  });

  const result = await findGameIdeas({
    participantCount: { min: 12, max: 12 }, availableMaterials: ['paper', 'pencils'],
    objectives: [{ ...requiredObjective, searchTerms: ['take turns', 'next player'] }],
  });
  assert.equal(result.games[0]?.activity.name, 'Pictures to Order');
  assert.equal(review.mock.callCount(), 1);
});

test('more indoor games remain available when ease of play is only a preference', async (t) => {
  const preferred = 'Simple setup and play';
  const review = mockObjectiveReview(t, (games) => {
    assert.equal(games.length, 20);
    const clapping = games.find(({ name }) => name === 'Clapping Song');
    assert.ok(clapping);
    return [{ gameNumber: clapping.gameNumber, objectiveNumber: 1, status: 'supported' as const }];
  });
  const result = await findGameIdeas({
    environment: 'indoor',
    participantCount: { min: 3, max: 3 },
    availableMaterials: ['music player'],
    objectives: [{ description: preferred, priority: 'preferred', searchTerms: [] }],
  }, undefined, { excludeActivityIds: ['bancroft-235-simon-says'] });

  assert.equal(result.games.length, 3);
  assert.equal(result.games[0]?.activity.name, 'Clapping Song');
  assert.deepEqual(result.games[0]?.fitNotes, []);
  for (const { activity, fitNotes } of result.games.slice(1)) {
    assert.notEqual(activity.name, 'Simon Says');
    assert.ok(fitNotes?.includes(`Check whether it supports: ${preferred}`));
  }
  assert.equal(review.mock.callCount(), 1);
});

test('open age bounds and missing group size use catalog evidence', async () => {
  const name = 'Animal Farm';
  const facts = { name, ageYears: { min: 8, max: 9 } };
  assert.match((await findGameIdeas(facts)).games[0]?.fitNotes?.join(' ') ?? '', /group size/);
  assert.equal((await findGameIdeas({ ...facts, participantCount: { min: 12, max: 12 } })).games[0]?.activity.name, name);
  assert.match((await findGameIdeas({ ...facts, participantCount: { min: 4, max: 4 } })).namedGameIssue?.type ?? '', /groupFit/);

  const openAge = await findGameIdeas({
    name: 'Superstar', ageYears: { min: 10, max: null }, participantCount: { min: 12, max: 12 },
  });
  assert.equal(openAge.games[0]?.activity.name, 'Superstar');
  assert.deepEqual(openAge.games[0]?.fitNotes, []);
  const knownAge = await findGameIdeas({
    name: 'Keep Moving', ageYears: { min: 14, max: 14 }, participantCount: { min: 20, max: 20 }, environment: 'classroom',
  });
  assert.equal(knownAge.games[0]?.activity.name, 'Keep Moving');
  const sparse = await findGameIdeas({
    name: 'Birds Fly', ageYears: { min: 8, max: 8 }, availableMinutes: { min: null, max: 5 },
    environment: { other: 'community centre' },
  });
  assert.equal(sparse.games[0]?.activity.name, 'Birds Fly');
  assert.match(sparse.games[0]?.fitNotes?.join(' ') ?? '', /age range.*play window.*community centre/);
});

test('equipment alternatives, optional items, and venue categories are checked explicitly', async () => {
  async function checks(activityId: string, constraints: Parameters<typeof checkInput.parse>[0]) {
    return withCatalogClient(async (client) => {
      const result = await client.callTool({ name: 'check_activity_constraints', arguments: { activityId, constraints } });
      return checkOutput.parse(result.structuredContent).checks;
    });
  }
  const arena = 'playworks-skill-guide-arena-flag-tag';
  assert.equal((await checks(arena, { availableMaterials: ['bandanas'] }))[0].status, 'supported');
  assert.equal((await checks(arena, { availableMaterials: ['20 bandanas'] }))[0].status, 'supported');
  assert.equal((await checks(arena, { availableMaterials: [] }))[0].status, 'conflicting');
  const saturn = 'equitas-play-it-fair-from-saturn-to-jupiter';
  assert.equal((await checks(saturn, { availableMaterials: ['1 backpack'] }))[0].status, 'unknown');
  assert.equal((await checks(saturn, { availableMaterials: ['4 backpacks'] }))[0].status, 'supported');
  const zoo = 'hop-skip-physical-literacy-loose-at-the-zoo';
  assert.equal((await checks(zoo, { availableMaterials: ['two ropes'] }))[0].status, 'supported');
  const pacman = 'playworks-skill-guide-pacman-tag';
  assert.equal((await checks(pacman, { environment: 'gymnasium' }))[0].status, 'supported');
  assert.equal((await checks(pacman, { environment: 'indoor' }))[0].status, 'unknown');
  assert.equal((await checks(pacman, { environment: 'classroom' }))[0].status, 'unknown');
  assert.equal((await checks(pacman, { environment: { other: 'library' } }))[0].status, 'unknown');
  assert.equal(checkInput.safeParse({ activityId: pacman, constraints: { environment: 'gym' } }).success, false);

  const facts = { name: 'Arena Flag Tag', participantCount: { min: 12, max: 12 } };
  assert.match((await findGameIdeas(facts)).games[0]?.fitNotes?.join(' ') ?? '', /required equipment/);
  assert.equal((await findGameIdeas({ ...facts, availableMaterials: ['bandanas'] })).games[0]?.activity.id, arena);
  assert.equal((await findGameIdeas({ ...facts, availableMaterials: [] })).games.length, 0);
  const flexible = await findGameIdeas({ ...facts, availableMaterials: [], preferredFields: ['availableMaterials'] });
  assert.match(flexible.games[0]?.fitNotes?.join(' ') ?? '', /requires/);

  const activity = game(1, turnRule).activity;
  assert.equal(activitySchema.safeParse({ ...activity, recommendedAge: { min: 14, max: 8 } }).success, false);
  assert.equal(activitySchema.safeParse({ ...activity, participantCount: { min: 2.5, max: null } }).success, false);
});

test('guide terms add up to four games without displacing the twenty request candidates', async (t) => {
  const guided = [
    game(21, `${turnRule} ${partnerRule}`),
    game(22, partnerRule),
    ...[23, 24, 25].map((position) => game(position, `${turnRule} ${partnerRule}`)),
  ];
  const review = t.mock.fn(async (games: ReturnType<typeof game>[]) => matchRules(games, true));
  const ranked = await reviewRankedCandidates([...baseline, ...guided], [requiredObjective], guideObjective, review);

  assert.deepEqual(review.mock.calls[0].arguments[0], [...baseline, ...guided.slice(0, 4)]);
  assert.equal(review.mock.callCount(), 1);
  assert.equal(ranked[0]?.activity.id, 'game-21');
  assert.equal(ranked[0]?.matchesGuide, true);
  assert.ok(ranked.some(({ activity }) => activity.id === 'game-20'));
  assert.ok(ranked.find(({ activity }) => activity.id === 'game-22')?.fitNotes.some((note) => note.includes('Players take turns')));
});

test('a failed review keeps plausible games and marks objectives to check', async () => {
  const ranked = await reviewRankedCandidates(baseline, [requiredObjective], guideObjective, async () => {
    throw new Error('Review unavailable');
  });
  assert.deepEqual(ranked.map(({ activity }) => activity.id), baseline.map(({ activity }) => activity.id));
  assert.ok(ranked.every(({ fitNotes }) => fitNotes.includes('Check whether it supports: Players take turns.')));
});

test('only documented conflicts disqualify candidates and out-of-range reviews are ignored', async () => {
  const equivalentRule = 'One child chooses a movement, then passes the choice to the next child.';
  const games = [game(1, equivalentRule), game(2, partnerRule), game(3, turnRule)];
  const ranked = await reviewRankedCandidates(games, [requiredObjective], guideObjective, async () => [
    { gameNumber: 1, objectiveNumber: 1, status: 'supported' },
    { gameNumber: 2, objectiveNumber: 1, status: 'conflicting' },
    { gameNumber: 3, objectiveNumber: 3, status: 'conflicting' },
    { gameNumber: 4, objectiveNumber: 1, status: 'conflicting' },
  ]);
  assert.deepEqual(ranked.map(({ activity }) => activity.id), ['game-1', 'game-3']);
  assert.deepEqual(ranked[1]?.fitNotes, ['Check whether it supports: Players take turns.']);
});

test('looking up rules by ID or title uses one MCP call and rejects ambiguous titles', async (t) => {
  const call = t.mock.method(Client.prototype, 'callTool');
  assert.equal((await findGameRules({ activityId: 'playworks-four-corners' }))?.name, 'Four Corners');
  assert.equal((await findGameRules({ name: 'Octopus' }))?.name, 'Octopus');
  assert.equal((await findGameRules({ name: 'four corner' }))?.name, 'Four Corners');
  assert.equal(await findGameRules({ name: 'ball' }), null);
  assert.deepEqual(call.mock.calls.map(({ arguments: [request] }) => request.name), Array(4).fill('get_activity_details'));
});

test('MCP returns concise candidates and keeps compatibility checks available on demand', async () => {
  await withCatalogClient(async (client) => {
    const activityId = 'playworks-four-corners';
    const tools = await client.listTools();
    const lookup = tools.tools.find(({ name }) => name === 'get_activity_details');
    assert.equal(lookup?.inputSchema.type, 'object');
    const invalid = await client.callTool({ name: 'get_activity_details', arguments: { activityId, name: 'Four Corners' } });
    assert.equal(invalid.isError, true);

    const constraints = { participantCount: { min: 12, max: 12 }, availableMinutes: { min: null, max: 10 } };
    const result = await client.callTool({ name: 'find_activity_candidates', arguments: { name: 'Four Corners', constraints } });
    const { candidates } = candidateOutput.parse(result.structuredContent);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]?.activity.id, activityId);
    assert.deepEqual(candidates[0]?.fitNotes, []);
    assert.deepEqual(candidates[0]?.activity.constraints, ['four identifiable corners']);
    const checked = await client.callTool({ name: 'check_activity_constraints', arguments: { activityId, constraints } });
    assert.equal(checkOutput.parse(checked.structuredContent).status, 'supported');
  });
});
