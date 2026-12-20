import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadEnvConfig } from '@next/env';
import type { ActivityRequest } from '../src/server/agent/conversation-state';
import { findGameIdeas } from '../src/server/services/catalog-service';

loadEnvConfig(process.cwd(), true);

const request: ActivityRequest = {
  ageYears: { min: 7, max: 7 },
  participantCount: { min: 12, max: 12 },
  environment: 'indoor',
  availableMinutes: { min: null, max: 20 },
  availableMaterials: [],
  venueConditions: { 'playworks-four-corners': { 'four identifiable corners': true } },
};
const guideQuery = 'For children ages 6–8 learning social skills, does the Equitas Play It Fair! guide recommend games in pairs or larger groups?';
const pairingGame = 'equitas-play-it-fair-reflecting-emotions';
const fourCorners = 'playworks-four-corners';
const pairedPlayEvidence = /(?:in pairs|teams of (?:2|two))/i;

function assertPairingGuidance(guidance: Awaited<ReturnType<typeof findGameIdeas>>['guidance']) {
  assert.ok(guidance && typeof guidance === 'object');
  assert.match(guidance.guideTitle, /Play It Fair!/i);
  assert.match(guidance.recommendation, pairedPlayEvidence);
}

test('a guide recommendation about pairs moves a verified pairing game to the top', async () => {
  const baseline = await findGameIdeas(request);
  const grounded = await findGameIdeas(request, guideQuery);
  assert.equal(baseline.games[0]?.activity.id, fourCorners);
  const match = grounded.games[0];
  const ranking = grounded.games.map(({ activity, guideEvidence }) => [activity.name, guideEvidence]);
  assert.equal(match?.activity.id, pairingGame, `Ranking: ${JSON.stringify(ranking)}. Guidance: ${JSON.stringify(grounded.guidance)}`);
  assertPairingGuidance(grounded.guidance);
  assert.ok(match.guideEvidence);
  assert.match(match.guideEvidence, /partner/i);
  assert.ok(match.activity.instructions.includes(match.guideEvidence));
});

test('the same guide recommendation cannot override a required time limit', async () => {
  const result = await findGameIdeas({ ...request, availableMinutes: { min: null, max: 10 } }, guideQuery);
  assertPairingGuidance(result.guidance);
  assert.ok(result.games.length);
  assert.ok(result.games.every(({ activity }) => activity.id !== pairingGame));
  assert.ok(result.games.every(({ activity }) => (activity.durationMinutes?.min ?? activity.durationMinutes?.max ?? Infinity) <= 10));
});
