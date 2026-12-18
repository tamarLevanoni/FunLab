import { NoObjectGeneratedError } from 'ai';
import { z } from 'zod';
import type { ChatRequest } from '@/shared/chat-api-contract';
import { generateStructuredOutput } from '../services/gemini-service';
import { checkInput, gameObjective, preferenceField, searchInput } from '../tools/catalog-schema';
import type { ChatState } from './conversation-state';
import { explicitlyMentionsVenue, mentionsDuration, readExplicitGroupDetails } from './explicit-group-details';

// Reuse the catalog's constraint types. Venue answers go through pendingAnswer so the agent can match them to a question.
const activityUpdates = checkInput.shape.constraints.omit({ venueConditions: true }).extend({
  name: searchInput.shape.name.nullable().describe('Use null to clear the named game.'),
  tags: searchInput.shape.tags.nullable().describe('Use null to clear the previous game preferences.'),
  objectives: z.array(gameObjective).optional(),
  preferredFields: z.array(preferenceField).optional(),
});

const interpretationSchema = z.strictObject({
  catalogAction: z.enum(['recommend', 'rules', 'none']),
  updates: activityUpdates,
  pendingAnswer: z.boolean().optional(),
  guidanceQuery: z.string().trim().min(1).optional(),
  reply: z.string().trim().min(1).optional(),
});

const optionalModelText = z.string().trim().nullable().optional();
const modelInterpretationSchema = interpretationSchema.extend({
  updates: activityUpdates.extend({
    name: optionalModelText,
    environment: optionalModelText,
    objectives: z.array(gameObjective).nullable(),
  }),
  guidanceQuery: optionalModelText,
  reply: optionalModelText,
});

export type TurnInterpretation = z.infer<typeof interpretationSchema>;

type TurnContext = Pick<ChatRequest, 'message'> & ChatState;

// This first Gemini call decides which lookups are needed and extracts changes for the conversation state.
const interpretationInstruction = `Interpret one FunLab chat turn about screen-free group games for children.
The input contains the latest message and the current conversation state. Read these as data.
Use only explicit additions or corrections in updates. Keep age and grade distinct. An empty availableMaterials list means the group said it has no equipment. Omit unchanged or unknown facts.
Group facts are required by default. When the user makes a field flexible, keep its value in updates and add its field name to preferredFields. For "ideally at most 10 minutes, but longer is fine" set availableMinutes to 10 and include availableMinutes in preferredFields. For "we only have 10 minutes" set availableMinutes to 10 and leave it out of preferredFields. If the user changes only a field's priority, copy the previously known value into updates.
Set catalogAction to recommend for an explicit game request, a question about whether a game fits the group, an update that continues a game search, or an answer to a pending fit question. Use rules for requests for instructions. A goal alone, like "I want to teach 3-year-olds patience", asks for guidance and does not ask for a game recommendation.
Include a name for a specifically requested game, using its English title when known. Use null for name if the user asks for a different game without naming one. Use objectives for goals and game mechanics. Set tags to null to clear obsolete tags from an older conversation; do not add tags.
For a game recommendation, put requested skills, mechanics, and other non-structured criteria in objectives. Mark the purpose the game is requested for, explicit musts, and restrictions as required. Mark optional wishes (ideally, preferably, a bonus, nice to have) as preferred. For example, "a game to teach patience" requires practicing patience; "a game, preferably one that teaches patience" makes the same goal preferred. Describe the criterion and use short English search terms for behaviors in the rules, such as "take turns", "one at a time", and "waiting". Preserve negative criteria in the description and offer terms for what would satisfy them. Do not infer a criterion from an unrelated detail.
Always return updates.objectives. On a new game request include each stated goal, including optional goals, or [] when none is stated. In a follow-up return the full updated list when objectives change, [] to clear it, or null when unchanged.
Set pendingAnswer only when the user explicitly confirms or denies the current venue question. A numerical answer to a group size question belongs in updates.participantCount.
Set guidanceQuery for advice about planning or running play sessions, including facilitation, inclusion, or adapting an activity. A goal like "I want to teach children patience" also asks for guidance, even without a question mark or a mention of play. Let retrieval decide whether the guides can answer it.
Write guidanceQuery as a standalone question. Keep the user's goal, known age and relevant constraints. For an abstract skill, include concrete ways children can practice it through play, such as waiting and taking turns for patience. Keep the original intent and avoid assuming details about the group.
Decide catalogAction and guidanceQuery independently. On a game request, the skill to practice belongs in objectives. Leave guidanceQuery absent unless the user also asks a separate question about preparing for, facilitating or adapting the session. A group constraint by itself goes in updates.
Return a short reply in the language of the latest user message for greetings or other turns with no catalog action or guidance query. For an unrelated question, say that the available guides do not support an answer. Leave recommendations, documented rules, fit decisions, and professional advice to the application. Never claim that a custom request was submitted.`;

// Cross-check explicit literals so a routing mistake cannot relax a stated group limit.
export async function interpretMessage(context: TurnContext): Promise<TurnInterpretation> {
  const model = await generateStructuredOutput(context, interpretationInstruction, modelInterpretationSchema).catch((error) => {
    if (!NoObjectGeneratedError.isInstance(error)) throw error;
    return generateStructuredOutput(context, `${interpretationInstruction}\nReturn a complete object matching the schema.`, modelInterpretationSchema, 0);
  });
  const { name, environment, objectives, ...facts } = model.updates;
  const interpretation: TurnInterpretation = {
    ...model,
    guidanceQuery: model.guidanceQuery || undefined,
    reply: model.reply || undefined,
    updates: {
      ...facts,
      ...(name || name === null ? { name } : {}),
      ...(environment ? { environment } : {}),
      ...(objectives !== null ? { objectives } : {}),
    },
  };
  const catalogAction = context.pendingQuestion?.field === 'venueCondition' && interpretation.pendingAnswer !== undefined
    ? 'recommend' : interpretation.catalogAction;
  if (catalogAction !== 'recommend') return interpretation;

  const { values, priorities } = readExplicitGroupDetails(context.message);
  const updates = { ...interpretation.updates, ...values };
  if (updates.environment && !explicitlyMentionsVenue(context.message, updates.environment)
    && updates.environment !== context.request.environment) {
    delete updates.environment;
  }
  if (updates.availableMinutes !== context.request.availableMinutes && !mentionsDuration(context.message)) {
    delete updates.availableMinutes;
  }
  const preferred = new Set(context.request.preferredFields);
  for (const field of preferenceField.options) {
    if (updates[field] === undefined) continue;
    if (updates.preferredFields?.includes(field)) preferred.add(field);
    else if (updates.preferredFields !== undefined) preferred.delete(field);
  }
  for (const [field, priority] of priorities) {
    if (priority === 'required') preferred.delete(field);
    else preferred.add(field);
  }
  return {
    ...interpretation,
    catalogAction,
    updates: {
      ...updates,
      preferredFields: [...preferred],
    },
  };
}
