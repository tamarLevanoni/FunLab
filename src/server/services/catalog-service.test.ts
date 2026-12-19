import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { withCatalogClient } from '../mcp/catalog-mcp';
import { candidateOutput, checkOutput, type Activity } from '../tools/catalog-schema';
import { findGameRules, reviewRankedCandidates } from './catalog-service';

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

test('guide terms add up to four distinct games outside the explicit-objective shortlist', async (t) => {
  const guided = [
    game(21, `${turnRule} ${partnerRule}`),
    game(22, partnerRule),
    ...[23, 24, 25].map((position) => game(position, `${turnRule} ${partnerRule}`)),
  ];
  const review = t.mock.fn(async (games: ReturnType<typeof game>[]) => citeRules(games, true));
  const ranked = await reviewRankedCandidates([...baseline, ...guided], [requiredObjective], guideObjective, review);
  const reviewedIDs = review.mock.calls[0].arguments[0].map(({ activity }) => activity.id);

  assert.deepEqual(reviewedIDs, [...baseline.slice(0, 16), ...guided.slice(0, 4)].map(({ activity }) => activity.id));
  assert.equal(new Set(reviewedIDs).size, 20);
  assert.equal(review.mock.callCount(), 1);
  assert.equal(ranked[0]?.activity.id, 'game-21');
  assert.equal(ranked[0]?.guideEvidence, partnerRule);
  assert.ok(ranked.every(({ activity }) => activity.id !== 'game-22'), 'Guide evidence alone must not satisfy the required objective');
});

test('unused guide slots go to the regular shortlist and a failed guided review restores it in full', async (t) => {
  const eligible = [...baseline, game(21, `${turnRule} ${partnerRule}`), game(22, turnRule)];
  const check = t.mock.fn(async (games: ReturnType<typeof game>[], objectives: { description: string }[]) => {
    if (objectives.some(({ description }) => description === guideObjective.description)) throw new Error('Guided review unavailable');
    return citeRules(games, false);
  });
  const ranked = await reviewRankedCandidates(eligible, [requiredObjective], guideObjective, check);
  assert.deepEqual(check.mock.calls[0].arguments[0], [...baseline.slice(0, 19), eligible[20]]);
  assert.deepEqual(check.mock.calls[1].arguments[0], baseline);
  assert.deepEqual(ranked.map(({ activity }) => activity.id), baseline.map(({ activity }) => activity.id));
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
