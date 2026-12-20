import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { formatSourcedReply } from '../src/server/agent/format-answer';
import { resolveTurn } from '../src/server/agent/resolve-turn';
import { withCatalogClient } from '../src/server/mcp/catalog-mcp';
import { findGameIdeas, findGameRules, reviewRankedCandidates } from '../src/server/services/catalog-service';
import { activitySchema, candidateOutput, checkInput, checkOutput, type Activity } from '../src/server/tools/catalog-schema';

const requiredObjective = { description: 'Players take turns.', priority: 'required' as const, searchTerms: ['take turns'] };
const guideObjective = { description: 'Guide evidence: Pair work.', priority: 'preferred' as const, searchTerms: ['partner'] };
const turnRule = 'Players take turns choosing a movement.';
const partnerRule = 'Face your partner.';
type Candidate = Parameters<typeof reviewRankedCandidates>[0][number];

function game(position: number, instructions: string): Candidate {
  const activity: Activity = {
    id: `game-${position}`, name: `Game ${position}`, instructions, tags: [], recommendedAge: null, recommendedGrades: null,
    participantCount: null, durationMinutes: null, materials: [], environments: null, constraints: null,
  };
  return { activity, unmetPreferences: [] };
}

function citeRules(games: ReturnType<typeof game>[], withGuide: boolean) {
  return games.flatMap(({ activity }, index) => [
    ...(activity.instructions.includes(turnRule) ? [{ gameNumber: index + 1, objectiveNumber: 1, evidence: turnRule }] : []),
    ...(withGuide && activity.instructions.includes(partnerRule) ? [{ gameNumber: index + 1, objectiveNumber: 2, evidence: partnerRule }] : []),
  ]);
}

const baseline = Array.from({ length: 20 }, (_, index) => game(index + 1, turnRule));

test('missing guide evidence is shown only when there is nothing else to show', () => {
  const venue = { game: { id: 'four-corners', name: 'Four Corners' }, condition: 'four identifiable corners' };
  const clarification = formatSourcedReply({
    type: 'recommendations',
    result: { games: [], clarification: { field: 'venueCondition', venue }, guidance: 'insufficient' },
  }, undefined, 1);
  assert.equal(clarification.answer, 'Can the play area meet this requirement? four identifiable corners');
  assert.deepEqual(clarification.venueQuestion, { ...venue, venueRevision: 1 });

  const rules = formatSourcedReply({ type: 'rules', game: game(1, turnRule).activity }, 'insufficient', 0);
  assert.equal(rules.answer, '');
  assert.equal(rules.games[0]?.instructions, turnRule);

  const standalone = formatSourcedReply(undefined, 'insufficient', 0);
  assert.equal(standalone.answer, 'I couldn’t find a supported answer in the available guides.');
});

function mockRuleReview(
  t: TestContext,
  review: (games: { gameNumber: number; name: string; rules: string }[]) => { gameNumber: number; objectiveNumber: number; evidence: string }[],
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
      candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify({ matches: review(games) }) }] }, finishReason: 'STOP' }],
    });
  };
  return t.mock.method(globalThis, 'fetch', respond);
}

test('a named fit check accepts time in the documented range and explains a mismatch', async () => {
  async function reply(message: string, facts: { participantCount?: number; availableMinutes: number }) {
    const { state } = await resolveTurn(message, {
      interpretMessage: async () => ({
        updates: { name: 'Four Corners', ...facts },
        venueConfirmations: [],
        intent: { type: 'recommendGames', objectives: [], rankingQuery: null },
      }),
      findGameIdeas, findGameRules, findGuidance: async () => [],
    }, {
      request: { venueConditions: { 'playworks-four-corners': { 'four identifiable corners': true } } },
      venueRevision: 0, history: [],
    });
    return state.history.at(-1)?.assistant ?? '';
  }

  const tooShort = await reply('Four Corners for 12 kids in 4 minutes?', { participantCount: 12, availableMinutes: 4 });
  assert.match(tooShort, /^Four Corners\. .*at least 5 minutes/);
  const withinRange = await reply('Would 8 minutes be enough for Four Corners?', { participantCount: 12, availableMinutes: 8 });
  assert.match(withinRange, /^These games fit[\s\S]+Four Corners/);
  const needsCount = await reply('Can we play Four Corners in 10 minutes?', { availableMinutes: 10 });
  assert.equal(needsCount, 'How many children will play?');
});

test('a named game explains when its rules cannot verify a required objective', async (t) => {
  mockRuleReview(t, () => []);
  const { state } = await resolveTurn('Can we play Four Corners without elimination?', {
    interpretMessage: async () => ({
      updates: { name: 'Four Corners', participantCount: 12 },
      venueConfirmations: [],
      intent: {
        type: 'recommendGames',
        objectives: [{ userWording: 'without elimination', priority: 'required', description: 'Everyone keeps playing', searchTerms: ['elimination'] }],
        rankingQuery: null,
      },
    }),
    findGameIdeas, findGameRules, findGuidance: async () => [],
  }, {
    request: { venueConditions: { 'playworks-four-corners': { 'four identifiable corners': true } } },
    venueRevision: 0, history: [],
  });
  assert.equal(state.history.at(-1)?.assistant, 'Four Corners. I could not verify the requirement “Everyone keeps playing” in the documented rules.');
});

test('an open search shortlists similar wording and still requires a real quote', async (t) => {
  const evidence = 'The next player names another detail to fit into the same picture.';
  const review = mockRuleReview(t, (games) => {
    assert.equal(games.length, 20);
    const similar = games.find(({ name }) => name === 'Pictures to Order');
    assert.ok(similar, 'The game should reach rule review through related wording');
    assert.ok(similar.rules.includes(evidence));
    const other = games.find(({ rules }) => !rules.includes(evidence));
    assert.ok(other);
    return [other, similar].map(({ gameNumber }) => ({ gameNumber, objectiveNumber: 1, evidence }));
  });

  const result = await findGameIdeas({
    participantCount: 12, availableMaterials: ['paper', 'pencils'],
    objectives: [{ ...requiredObjective, userWording: 'משחק בתורות' }],
  });
  assert.deepEqual(result.games.map(({ activity }) => activity.name), ['Pictures to Order']);
  assert.equal(review.mock.callCount(), 1);
});

test('open bounds, audience measures, and missing group size use documented evidence', async () => {
  const name = 'Animal Farm';
  const venueConditions = { 'playworks-skill-guide-animal-farm': { 'safe boundaries and room for the group to move': true } };
  const facts = { name, ageYears: 8, grade: '3' as const, venueConditions };
  assert.equal((await findGameIdeas(facts)).clarification?.field, 'participantCount');
  assert.equal((await findGameIdeas({ ...facts, participantCount: 12 })).games[0]?.activity.name, name);
  assert.match((await findGameIdeas({ ...facts, participantCount: 4 })).namedGameIssue?.type ?? '', /groupFit/);

  const openGrade = await findGameIdeas({ name: 'Superstar', grade: '5', participantCount: 12 });
  assert.equal(openGrade.games[0]?.activity.name, 'Superstar');
  const knownAge = await findGameIdeas({
    name: 'Keep Moving', ageYears: 14, grade: '8', participantCount: 20, environment: 'classroom',
  });
  assert.equal(knownAge.games[0]?.activity.name, 'Keep Moving');
  const rejected = await findGameIdeas({ ageYears: 0, environment: 'classroom' });
  assert.equal(rejected.games.length, 0);
  assert.equal(rejected.noMatchReason?.type, 'groupFit');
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

  const facts = { name: 'Arena Flag Tag', participantCount: 12,
    venueConditions: { [arena]: { 'large marked area': true } } };
  assert.equal((await findGameIdeas(facts)).clarification?.field, 'availableMaterials');
  assert.equal((await findGameIdeas({ ...facts, availableMaterials: ['bandanas'] })).games[0]?.activity.id, arena);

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
  const review = t.mock.fn(async (games: ReturnType<typeof game>[]) => citeRules(games, true));
  const ranked = await reviewRankedCandidates([...baseline, ...guided], [requiredObjective], guideObjective, review);

  assert.deepEqual(review.mock.calls[0].arguments[0], [...baseline, ...guided.slice(0, 4)]);
  assert.equal(review.mock.callCount(), 1);
  assert.equal(ranked[0]?.activity.id, 'game-21');
  assert.equal(ranked[0]?.guideEvidence, partnerRule);
  assert.ok(ranked.some(({ activity }) => activity.id === 'game-20'));
  assert.ok(ranked.every(({ activity }) => activity.id !== 'game-22'), 'Guide evidence alone must not satisfy the required objective');
});

test('a failed guided review still checks the full request shortlist', async (t) => {
  const eligible = [...baseline, game(21, `${turnRule} ${partnerRule}`), game(22, turnRule)];
  const check = t.mock.fn(async (games: ReturnType<typeof game>[], objectives: { description: string }[]) => {
    if (objectives.some(({ description }) => description === guideObjective.description)) throw new Error('Guided review unavailable');
    return citeRules(games, false);
  });
  const ranked = await reviewRankedCandidates(eligible, [requiredObjective], guideObjective, check);
  assert.deepEqual(check.mock.calls[0].arguments[0], [...baseline, eligible[20]]);
  assert.deepEqual(check.mock.calls[1].arguments[0], baseline);
  assert.deepEqual(ranked.map(({ activity }) => activity.id), baseline.map(({ activity }) => activity.id));
});

test('a guide-only candidate needs a verified rule quote to enter the results', async (t) => {
  const supported = game(21, partnerRule);
  const unsupported = game(22, 'Choose a partner before play.');
  const review = t.mock.fn(async (_games: Candidate[]) => [
    { gameNumber: 20, objectiveNumber: 1, evidence: partnerRule },
    { gameNumber: 21, objectiveNumber: 1, evidence: partnerRule },
    { gameNumber: 22, objectiveNumber: 1, evidence: partnerRule },
  ]);

  const ranked = await reviewRankedCandidates([...baseline, supported, unsupported], [], guideObjective, review);

  assert.deepEqual(review.mock.calls[0].arguments[0], [...baseline, supported, unsupported]);
  assert.deepEqual(ranked.map(({ activity }) => activity.id), [supported, ...baseline].map(({ activity }) => activity.id));
  assert.equal(ranked.at(-1)?.guideEvidence, undefined);
});

test('a paraphrased objective can be supported by a real rule and every required objective needs evidence', async () => {
  const equivalentRule = 'One child chooses a movement, then passes the choice to the next child.';
  const games = [game(1, equivalentRule), game(2, partnerRule), game(3, turnRule)];
  const ranked = await reviewRankedCandidates(games, [requiredObjective], guideObjective, async () => [
    { gameNumber: 1, objectiveNumber: 1, evidence: equivalentRule },
    { gameNumber: 2, objectiveNumber: 2, evidence: partnerRule },
    { gameNumber: 3, objectiveNumber: 1, evidence: 'All pairs take turns.' },
  ]);
  assert.deepEqual(ranked.map(({ activity }) => activity.id), ['game-1']);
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

    const constraints = { participantCount: 12, availableMinutes: 10 };
    const result = await client.callTool({ name: 'find_activity_candidates', arguments: { name: 'Four Corners', constraints } });
    const { candidates } = candidateOutput.parse(result.structuredContent);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]?.activity.id, activityId);
    assert.deepEqual(candidates[0]?.clarification, { field: 'venueCondition', condition: 'four identifiable corners' });
    const checked = await client.callTool({ name: 'check_activity_constraints', arguments: { activityId, constraints } });
    assert.ok(checkOutput.parse(checked.structuredContent).checks.some(({ field, status }) => field === 'venueCondition' && status === 'unknown'));
  });
});
