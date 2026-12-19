import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadEnvConfig } from '@next/env';
import { z } from 'zod';
import { interpretMessage } from '../src/server/agent/interpret-message';
import { generateStructuredOutput } from '../src/server/services/gemini-service';
import type { ChatRequest } from '../src/shared/chat-api-contract';

const chatReply = z.object({ conversationId: z.uuid(), answer: z.string().trim().min(1) });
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

async function sendMessage(endpoint: URL, body: ChatRequest) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(125_000),
  });
  const payload: unknown = await response.json();
  assert.equal(response.status, 200, `Chat returned ${response.status} for ${JSON.stringify(body.message)}: ${JSON.stringify(payload)}`);
  return chatReply.parse(payload);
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
  assert.match(rules.answer, /Four Corners[\s\S]+four corners/i);

  const confirmed = await sendMessage(endpoint, {
    conversationId: first.conversationId,
    message: 'Back to the room question: yes, we have four corners the children can tell apart. Four more children joined. Does the game fit now?',
  });
  assert.match(confirmed.answer, /These games fit the details you provided\.\s+Four Corners/);
});

test('natural requests preserve the user’s goals and use guidance when it can inform the choice', async (t) => {
  loadEnvConfig(process.cwd(), true);
  const message = 'יש לי 12 ילדים שלא מכירים. איזה משחק יעזור להם להכיר?';
  const plan = (message: string) => interpretMessage({ message, request: {}, venueRevision: 0, history: [] });

  await t.test('a social goal and a later correction keep the same purpose', async () => {
    const first = await plan(message);
    const choice = first.tools.find((tool) => tool.tool === 'recommendGames');
    assert.ok(choice?.guideQuery);
    assert.equal(first.updates.participantCount, 12);
    const objective = choice.objectives.find(({ userWording, priority }) => priority === 'required' && userWording.includes('להכיר'));
    assert.ok(objective, JSON.stringify(choice.objectives));

    const later = await interpretMessage({
      message: 'בעצם יש 16 ילדים. איזה משחק יתאים?',
      request: { ...first.updates, objectives: choice.objectives },
      venueRevision: 0,
      history: [{ user: message, assistant: 'אחפש משחק שיעזור להם להכיר.' }],
    });
    const updated = later.tools.find((tool) => tool.tool === 'recommendGames');
    assert.ok(updated?.guideQuery);
    assert.equal(later.updates.participantCount, 16);
    assert.ok(updated.objectives.some(({ userWording, priority }) => priority === 'required' && userWording.includes('להכיר')));
  });

  await t.test('a request with logistics alone searches the catalog', async () => {
    const { tools, updates } = await plan('יש לי 12 ילדים ו־10 דקות. אין ציוד. מה אפשר לשחק?');
    assert.deepEqual(tools, [{ tool: 'recommendGames', objectives: [], guideQuery: null }]);
    assert.equal(updates.participantCount, 12);
    assert.equal(updates.availableMinutes, 10);
    assert.deepEqual(updates.availableMaterials, []);
  });

  await t.test('required and preferred mechanics both survive', async () => {
    const { tools } = await plan('I need a game with no elimination. Some movement would be nice.');
    const choice = tools.find((tool) => tool.tool === 'recommendGames');
    assert.equal(choice?.guideQuery, null);
    assert.ok(choice.objectives.some(({ userWording, priority }) => priority === 'required' && /elimination/i.test(userWording)));
    assert.ok(choice.objectives.some(({ userWording, priority }) => priority === 'preferred' && /movement/i.test(userWording)));
  });

  await t.test('a standalone advice question searches the guides', async () => {
    const { tools } = await plan('How can I help shy kids join in during a game?');
    assert.deepEqual(tools.map(({ tool }) => tool), ['retrieveGuidance']);
  });
});
