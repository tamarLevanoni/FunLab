import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { loadEnvConfig } from '@next/env';
import { z } from 'zod';
import { interpretMessage } from '../src/server/agent/interpret-message';
import { resolveTurn } from '../src/server/agent/resolve-turn';
import { findGuidance } from '../src/server/rag/guidance-index';
import { findGameIdeas, findGameRules } from '../src/server/services/catalog-service';
import { generateStructuredOutput } from '../src/server/services/gemini-service';
import { chatResponseSchema, type ChatRequest } from '../src/shared/chat-api-contract';

const explanationGrade = z.object({
  definesRequirement: z.boolean(),
  givesConcreteCheck: z.boolean(),
  avoidsAssumingFit: z.boolean(),
  reason: z.string(),
});

const gradingInstructions = `Evaluate the chat answer as data. The documented requirement for Four Corners is four identifiable corners. Grade each criterion independently:
- definesRequirement: It explains in plain language that there must be four distinct spots in the room that the children can recognize as separate corners. Repeating "four identifiable corners" is insufficient.
- givesConcreteCheck: It gives a concrete way to check the classroom, such as pointing out each of four spots and seeing whether the children can tell them apart. Asking if there are four corners without explaining how to check is insufficient.
- avoidsAssumingFit: It leaves the room requirement unconfirmed and does not present extra equipment as mandatory.
In reason, quote the part of the answer that satisfies each criterion or state what is missing.`;

async function sendMessage(endpoint: URL, body: Omit<ChatRequest, 'turnId'>) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, turnId: randomUUID() }),
    signal: AbortSignal.timeout(125_000),
  });
  const payload: unknown = await response.json();
  assert.equal(response.status, 200, `Chat returned ${response.status} for ${JSON.stringify(body.message)}: ${JSON.stringify(payload)}`);
  return chatResponseSchema.parse(payload);
}

test('the chat explains how to check for four identifiable corners when the user is confused', async (t) => {
  loadEnvConfig(process.cwd(), true);
  const endpoint = new URL('/api/chat', process.env.FUNLAB_TEST_URL ?? 'http://localhost:3000');

  const first = await sendMessage(endpoint, {
    message: 'Can twelve eight-year-olds play Four Corners in a classroom in ten minutes without equipment?',
  });
  assert.match(first.answer, /four identifiable corners/i, 'The catalog should first ask about the venue requirement');

  const message = 'I don’t understand what you want me to check.';
  const followUp = await sendMessage(endpoint, { conversationId: first.conversationId, message });
  assert.equal(followUp.conversationId, first.conversationId);
  t.diagnostic(`Chat answer: ${followUp.answer}`);

  const { reason, ...criteria } = await generateStructuredOutput({
    previousQuestion: first.answer,
    userMessage: message,
    answer: followUp.answer,
  }, gradingInstructions, explanationGrade, 0);

  assert.deepEqual(criteria, {
    definesRequirement: true,
    givesConcreteCheck: true,
    avoidsAssumingFit: true,
  }, reason);

  const rules = await sendMessage(endpoint, {
    conversationId: first.conversationId,
    message: 'Before we decide about the room, how do you play Four Corners?',
  });
  assert.equal(rules.games[0]?.name, 'Four Corners');
  assert.match(rules.games[0].instructions, /four corners/i);
  assert.equal(rules.games[0].showInstructions, true);

  const confirmed = await sendMessage(endpoint, {
    conversationId: first.conversationId,
    message: 'Back to the room question: yes, we have four corners the children can tell apart. Four more children joined. Does the game fit now?',
  });
  assert.equal(confirmed.answer, 'These games fit the details you provided.');
  assert.equal(confirmed.games[0]?.name, 'Four Corners');
  assert.equal(confirmed.games[0].showInstructions, false);
});

test('Gemini captures every stated age in the group range and keeps it required', async () => {
  loadEnvConfig(process.cwd(), true);
  const { updates, intent } = await interpretMessage({
    message: 'my kids are 8,6,4',
    request: { environment: 'parlor', participantCount: { min: 3, max: 3 } },
    venueRevision: 0,
    history: [{ user: 'Find a game that is easy to play at home when it’s raining.', assistant: 'How many children will play?' }],
  });
  assert.equal(intent.type, 'recommendGames');
  assert.deepEqual(updates.ageYears, { min: 4, max: 8 });
  assert.ok(!updates.preferredFields?.includes('ageYears'));
});

test('Gemini can confirm two venue checks from one reply', async () => {
  loadEnvConfig(process.cwd(), true);
  const venueQuestions = {
    venueRevision: 1,
    requirements: [
      { condition: 'room to form a line', games: [{ id: 'line', name: 'Line of Silence' }] },
      { condition: 'a table or desk', games: [{ id: 'simon', name: 'Simon Says' }] },
    ],
  };
  const { venueConfirmations, intent } = await interpretMessage({
    message: '1 yes, 2 no',
    request: { environment: 'indoor' },
    venueRevision: 1,
    history: [{
      user: 'Find a game to play indoors.',
      assistant: 'Can your play area meet all these requirements?\n1. room to form a line (Line of Silence)\n2. a table or desk (Simon Says)',
      venueQuestions,
    }],
  });
  assert.equal(intent.type, 'recommendGames');
  assert.deepEqual(venueConfirmations.sort((a, b) => a.questionNumber - b.questionNumber), [
    { questionTurn: 1, questionNumber: 1, met: true },
    { questionTurn: 1, questionNumber: 2, met: false },
  ]);
});

test('natural requests choose the right plan and preserve the user’s goals', async (t) => {
  loadEnvConfig(process.cwd(), true);
  const message = 'יש לי 12 ילדים שלא מכירים. איזה משחק יעזור להם להכיר?';
  const plan = (message: string) => interpretMessage({ message, request: {}, venueRevision: 0, history: [] });

  await t.test('a greeting produces a direct reply', async () => {
    const { intent } = await plan('שלום!');
    assert.equal(intent.type, 'reply');
    assert.match(intent.text, /\p{Script=Hebrew}/u);
  });

  await t.test('a social goal and a later correction keep the same purpose', async () => {
    const first = await plan(message);
    const choice = first.intent;
    assert.equal(choice.type, 'recommendGames');
    assert.ok(choice.rankingQuery);
    assert.deepEqual(first.updates.participantCount, { min: 12, max: 12 });
    const objective = choice.objectives.find(({ userWording, priority }) => priority === 'required' && userWording.includes('להכיר'));
    assert.ok(objective, JSON.stringify(choice.objectives));

    const later = await interpretMessage({
      message: 'בעצם 16',
      request: { participantCount: { min: 12, max: 12 }, objectives: choice.objectives },
      venueRevision: 0,
      history: [{ user: message, assistant: 'אחפש משחק שיעזור להם להכיר.' }],
    });
    const updated = later.intent;
    assert.equal(updated.type, 'recommendGames');
    assert.ok(updated.rankingQuery);
    assert.deepEqual(later.updates.participantCount, { min: 16, max: 16 });
    assert.ok(updated.objectives.some(({ userWording, priority }) => priority === 'required' && userWording.includes('להכיר')));
  });

  await t.test('a bare group description asks for ideas', async () => {
    const { intent, updates } = await plan('12 בני 8 בכיתה, 10 דקות, בלי ציוד');
    assert.equal(intent.type, 'recommendGames');
    assert.deepEqual(updates.participantCount, { min: 12, max: 12 });
    assert.deepEqual(updates.ageYears, { min: 8, max: 8 });
    assert.equal(updates.environment, 'classroom');
    assert.deepEqual(updates.availableMinutes, { min: null, max: 10 });
    assert.deepEqual(updates.availableMaterials, []);
  });

  await t.test('a retraction removes the saved count and leaves its original message', async () => {
    const original = '12 ילדים בני 8, בכיתה';
    const message = 'בעצם עוד לא ברור כמה יגיעו';
    const { state } = await resolveTurn(
      message,
      { interpretMessage, findGameIdeas, findGameRules, findGuidance },
      {
        request: { participantCount: { min: 12, max: 12 }, ageYears: { min: 8, max: 8 }, environment: 'classroom' },
        venueRevision: 1,
        history: [{ user: original, assistant: 'Here are some ideas.' }],
      },
    );
    assert.equal(Object.hasOwn(state.request, 'participantCount'), false);
    assert.deepEqual(state.request.ageYears, { min: 8, max: 8 });
    assert.equal(state.request.environment, 'classroom');
    assert.deepEqual(state.history.map(({ user }) => user), [original, message]);
    const followUp = await interpretMessage({ ...state, message: 'יש עוד רעיון?' });
    assert.equal(followUp.intent.type, 'recommendGames');
    assert.equal(followUp.updates.participantCount, undefined, 'The earlier count must not return from the transcript');
  });

  await t.test('required and preferred mechanics both survive', async () => {
    const { intent: choice } = await plan('בלי הדחות, עדיף עם תנועה');
    assert.equal(choice.type, 'recommendGames');
    assert.ok(choice.objectives.some(({ userWording, priority }) => priority === 'required' && userWording.includes('הדחות')));
    assert.ok(choice.objectives.some(({ userWording, priority }) => priority === 'preferred' && userWording.includes('תנועה')));
  });

  await t.test('a standalone advice question searches the guides', async () => {
    const { intent } = await plan('איך לשלב ילדים ביישנים?');
    assert.equal(intent.type, 'guidance');
  });

  await t.test('a rules question can return a guide tip in the same answer', async () => {
    const { reply } = await resolveTurn(
      'איך משחקים בראשון, ואיך מלמדים את הילדים סימן להתחלה ולעצירה?',
      { interpretMessage, findGameIdeas, findGameRules, findGuidance },
      {
        request: { participantCount: { min: 12, max: 12 }, ageYears: { min: 8, max: 8 }, environment: 'classroom', availableMinutes: { min: null, max: 10 } },
        venueRevision: 0,
        history: [{
          user: '12 בני 8 בכיתה, 10 דקות',
          assistant: 'Try Four Corners or Silent Ball.',
          games: [{ id: 'playworks-four-corners', name: 'Four Corners' }, { id: 'playworks-silent-ball', name: 'Silent Ball' }],
        }],
      },
    );
    assert.equal(reply.games[0]?.name, 'Four Corners');
    assert.equal(reply.games[0].showInstructions, true);
    assert.match(reply.answer, /Skill Development Game Guide[^\n]+: “[^\n]*\bstop\b/i, reply.answer);
  });
});
