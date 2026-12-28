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
  assert.equal(first.games[0]?.name, 'Four Corners');
  assert.deepEqual(first.games[0]?.constraints, ['four identifiable corners']);

  const message = 'The Four Corners card says we need four identifiable corners. How do I check that?';
  const followUp = await sendMessage(endpoint, { conversationId: first.conversationId, message });
  assert.equal(followUp.conversationId, first.conversationId);
  t.diagnostic(`Chat answer: ${followUp.answer}`);

  const { reason, ...criteria } = await generateStructuredOutput({
    spaceRequirements: first.games[0]?.constraints,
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
});

test('Gemini captures every stated age in the group range and keeps it required', async () => {
  loadEnvConfig(process.cwd(), true);
  const { request, toolCalls } = await interpretMessage({
    message: 'my kids are 8,6,4',
    request: { environment: 'parlor', participantCount: { min: 3, max: 3 } },
    history: [{ user: 'Find a game that is easy to play at home when it’s raining.', assistant: 'Here are some ideas.' }],
  });
  assert.ok(toolCalls.some(({ toolName }) => toolName === 'recommendGames'));
  assert.deepEqual(request.ageYears, { min: 4, max: 8 });
  assert.ok(!request.preferredFields?.includes('ageYears'));
});

test('Gemini converts Hebrew school grades to the same required age range as stated ages', async () => {
  loadEnvConfig(process.cwd(), true);
  for (const message of ['משחק לכיתה ג׳, בחצר', 'משחק לילדים בני 8–9, בחצר']) {
    const { request, toolCalls } = await interpretMessage({ message, request: {}, history: [] });
    assert.ok(toolCalls.some(({ toolName }) => toolName === 'recommendGames'));
    assert.deepEqual(request.ageYears, { min: 8, max: 9 });
    assert.ok(!request.preferredFields?.includes('ageYears'));
  }
});

test('natural requests choose the right plan and preserve the user’s goals', async (t) => {
  loadEnvConfig(process.cwd(), true);
  const message = 'יש לי 12 ילדים שלא מכירים. איזה משחק יעזור להם להכיר?';
  const plan = (message: string) => interpretMessage({ message, request: {}, history: [] });

  await t.test('a greeting produces a direct reply', async () => {
    const { text, toolCalls } = await plan('שלום!');
    assert.deepEqual(toolCalls, []);
    assert.match(text, /\p{Script=Hebrew}/u);
  });

  await t.test('a social goal and a later correction keep the same purpose', async () => {
    const first = await plan(message);
    const choice = first.toolCalls.find((call) => call.toolName === 'recommendGames')?.input;
    assert.ok(choice);
    assert.ok(choice.rankingQuery);
    assert.deepEqual(first.request.participantCount, { min: 12, max: 12 });
    const objective = choice.objectives.find(({ description, priority }) => priority === 'preferred' && /names|know|introduc|acquaint/i.test(description));
    assert.ok(objective, JSON.stringify(choice.objectives));

    const later = await interpretMessage({
      message: 'בעצם 16',
      request: { participantCount: { min: 12, max: 12 }, objectives: choice.objectives },
      history: [{ user: message, assistant: 'אחפש משחק שיעזור להם להכיר.' }],
    });
    const updated = later.toolCalls.find((call) => call.toolName === 'recommendGames')?.input;
    assert.ok(updated);
    assert.ok(updated.rankingQuery);
    assert.deepEqual(later.request.participantCount, { min: 16, max: 16 });
    assert.ok(updated.objectives.some(({ description, priority }) => priority === 'preferred' && /names|know|introduc|acquaint/i.test(description)));
  });

  await t.test('a bare group description asks for ideas', async () => {
    const { request, toolCalls } = await plan('12 בני 8 בכיתה, 10 דקות, בלי ציוד');
    assert.ok(toolCalls.some(({ toolName }) => toolName === 'recommendGames'));
    assert.deepEqual(request.participantCount, { min: 12, max: 12 });
    assert.deepEqual(request.ageYears, { min: 8, max: 8 });
    assert.equal(request.environment, 'classroom');
    assert.deepEqual(request.availableMinutes, { min: null, max: 10 });
    assert.deepEqual(request.availableMaterials, []);
  });

  await t.test('a retraction removes the saved count and leaves its original message', async () => {
    const original = '12 ילדים בני 8, בכיתה';
    const message = 'בעצם עוד לא ברור כמה יגיעו';
    const { state } = await resolveTurn(
      message,
      { interpretMessage, findGameIdeas, findGameRules, findGuidance },
      {
        request: { participantCount: { min: 12, max: 12 }, ageYears: { min: 8, max: 8 }, environment: 'classroom' },
        history: [{ user: original, assistant: 'Here are some ideas.' }],
      },
    );
    assert.equal(Object.hasOwn(state.request, 'participantCount'), false);
    assert.deepEqual(state.request.ageYears, { min: 8, max: 8 });
    assert.equal(state.request.environment, 'classroom');
    assert.deepEqual(state.history.map(({ user }) => user), [original, message]);
    const followUp = await interpretMessage({ ...state, message: 'יש עוד רעיון?' });
    assert.ok(followUp.toolCalls.some(({ toolName }) => toolName === 'recommendGames'));
    assert.equal(followUp.request.participantCount, undefined, 'The earlier count must not return from the transcript');
  });

  await t.test('required and preferred mechanics both survive', async () => {
    const { toolCalls } = await plan('בלי הדחות, עדיף עם תנועה');
    const choice = toolCalls.find((call) => call.toolName === 'recommendGames')?.input;
    assert.ok(choice);
    assert.ok(choice.objectives.some(({ description, priority }) => priority === 'required' && /eliminat|everyone|remain|all players/i.test(description)));
    assert.ok(choice.objectives.some(({ description, priority }) => priority === 'preferred' && /mov|active|physical/i.test(description)));
  });

  await t.test('a rainy day sets the venue and ease of play is a preference', async () => {
    const { request, toolCalls } = await plan('Find a game that is easy to play at home when it’s raining.');
    assert.equal(request.environment, 'indoor');
    assert.ok(!request.preferredFields?.includes('environment'));
    const choice = toolCalls.find((call) => call.toolName === 'recommendGames')?.input;
    assert.ok(choice?.objectives.length);
    assert.ok(choice.objectives.every(({ priority }) => priority === 'preferred'));
  });

  await t.test('a standalone advice question searches the guides', async () => {
    const { toolCalls } = await plan('איך לשלב ילדים ביישנים? רק עצת הנחיה, בלי להציע משחק.');
    assert.deepEqual(toolCalls.map(({ toolName }) => toolName), ['findGuidance']);
  });

  for (const message of ['how to practice listening?', 'איך לשלב ילדים ביישנים?']) {
    await t.test(`${message} looks for games and a facilitation tip`, async () => {
      const { toolCalls } = await plan(message);
      const choice = toolCalls.find((call) => call.toolName === 'recommendGames')?.input;
      assert.ok(choice?.objectives.length);
      assert.ok(toolCalls.some(({ toolName }) => toolName === 'findGuidance'));
    });
  }

  await t.test('a rules question can return a guide tip in the same answer', async () => {
    const { reply } = await resolveTurn(
      'איך משחקים בראשון, ואיך מלמדים את הילדים סימן להתחלה ולעצירה?',
      { interpretMessage, findGameIdeas, findGameRules, findGuidance },
      {
        request: { participantCount: { min: 12, max: 12 }, ageYears: { min: 8, max: 8 }, environment: 'classroom', availableMinutes: { min: null, max: 10 } },
        history: [{
          user: '12 בני 8 בכיתה, 10 דקות',
          assistant: 'Try Four Corners or Silent Ball.',
          games: [{ id: 'playworks-four-corners', name: 'Four Corners' }, { id: 'playworks-silent-ball', name: 'Silent Ball' }],
        }],
      },
    );
    assert.equal(reply.games[0]?.name, 'Four Corners');
    assert.equal(reply.games[0].showInstructions, true);
    const tip = reply.guidance.find(({ sourceTitle }) => /Skill Development Game Guide/i.test(sourceTitle));
    assert.ok(tip);
    assert.match(tip.action, /\bstop\b/i);
    assert.match(tip.sourceUrl, /^https:\/\/www\.playworks\.org\//);
  });
});
