import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findGameIdeas } from '../src/server/services/catalog-service';
import type { GroupConstraints } from '../src/server/tools/catalog-schema';
import { findGameRules } from '../src/server/tools/catalog-tools';

test('a documented game must fit the group’s age, size, time, and equipment', async () => {
  const request = {
    name: 'Four Corners',
    ageYears: { min: 8, max: 8 },
    participantCount: { min: 12, max: 12 },
    availableMinutes: { min: null, max: 10 },
  };
  const fit = await findGameIdeas(request);
  assert.equal(fit.games[0]?.activity.name, request.name);
  assert.deepEqual(fit.games[0]?.activity.constraints, ['four identifiable corners']);

  const conflicts: GroupConstraints[] = [
    { ageYears: { min: 8, max: 11 } },
    { participantCount: { min: 12, max: 61 } },
    { availableMinutes: { min: null, max: 4 } },
  ];
  for (const conflict of conflicts) {
    const result = await findGameIdeas({ ...request, ...conflict });
    assert.deepEqual(result.games, [], JSON.stringify(conflict));
    assert.match(result.message ?? '', /Four Corners.*(documented|requires)/);
  }

  const tag = { name: 'Arena Flag Tag', participantCount: request.participantCount };
  assert.equal((await findGameIdeas({ ...tag, availableMaterials: ['bandanas'] })).games[0]?.activity.name, tag.name);
  assert.deepEqual((await findGameIdeas({ ...tag, availableMaterials: [] })).games, []);
});

test('a partial title shared by several games needs clarification', async () => {
  const result = await findGameIdeas({ name: 'ball' });
  assert.deepEqual(result.games, []);
  assert.match(result.message ?? '', /Several games match/);
  assert.equal(await findGameRules({ name: 'ball' }), null);
});

test('an uncertain requirement gets a fit note and a known conflict disqualifies the game', async (t) => {
  const originalKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-key';
  t.after(() => {
    if (originalKey === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    else process.env.GOOGLE_GENERATIVE_AI_API_KEY = originalKey;
  });

  const conflictingAssessment = { gameNumber: 1, objectiveNumber: 1, status: 'conflicting' };
  const assessments: (typeof conflictingAssessment)[] = [];
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify({ assessments }) }] }, finishReason: 'STOP' }],
  }));

  const request = {
    name: 'Four Corners',
    participantCount: { min: 12, max: 12 },
    objectives: [{ description: 'Everyone keeps playing', priority: 'required' as const, searchTerms: ['everyone plays'] }],
  };
  const uncertain = await findGameIdeas(request);
  assert.equal(uncertain.games[0]?.activity.name, request.name);
  assert.deepEqual(uncertain.games[0]?.fitNotes, ['Check whether it supports: Everyone keeps playing']);

  assessments.push(conflictingAssessment);
  const rejected = await findGameIdeas(request);
  assert.deepEqual(rejected.games, []);
  assert.match(rejected.message ?? '', /rules conflict/);
});
