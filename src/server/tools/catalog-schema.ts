import { z } from 'zod';

export const grades = ['Pre-K', 'K', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] as const;
const grade = z.enum(grades);
const label = z.string().trim().min(1);
const labels = z.array(label);
const numberRange = z.strictObject({
  min: z.number().nonnegative().nullable(),
  max: z.number().nonnegative().nullable(),
});

// Catalog records use null for undocumented facts. An empty list can represent a confirmed absence.
export const activitySchema = z.strictObject({
  id: label,
  name: label,
  instructions: label,
  tags: labels,
  recommendedAge: numberRange.nullable(),
  recommendedGrades: z.strictObject({ min: grade.nullable(), max: grade.nullable() }).nullable(),
  participantCount: numberRange.nullable(),
  durationMinutes: numberRange.nullable(),
  materials: labels.nullable(),
  environments: labels.nullable(),
  constraints: labels.nullable(),
});

export const searchInput = z.strictObject({
  name: label.optional().describe('Part of the documented activity name, case insensitive.'),
  tags: labels.optional().describe('Catalog tags. Every supplied tag must match.'),
  limit: z.number().int().min(1).max(20).optional().describe('Maximum results, default 10.'),
});

export const searchOutput = z.strictObject({
  activities: z.array(activitySchema.pick({ id: true, name: true, tags: true })),
});

export const detailsInput = z.strictObject({
  activityId: label.optional().describe('The stable activity ID.'),
  name: label.optional().describe('An exact or unique partial activity title.'),
}).refine(({ activityId, name }) => Boolean(activityId) !== Boolean(name), 'Provide one activity ID or title.');
export const detailsOutput = z.strictObject({
  status: z.enum(['found', 'not_found']),
  activity: activitySchema.nullable(),
});

// Omitted constraint fields mean the group has not provided that information.
const constraints = z.strictObject({
  ageYears: z.number().nonnegative().optional().describe('Known age in years.'),
  grade: grade.optional().describe('Known school grade. Use catalog labels such as Pre-K and K.'),
  participantCount: z.number().int().positive().optional(),
  availableMinutes: z.number().nonnegative().optional().describe('Maximum time available for play.'),
  availableMaterials: labels.optional().describe('Confirmed available equipment. An empty list means none.'),
  environment: label.optional().describe('Documented venue label, such as classroom or outdoor.'),
  venueConditions: z.record(label, z.boolean()).optional()
    .describe('Confirmed conditions keyed by the exact wording in the activity record.'),
  accessibilityNeeds: labels.optional().describe('Explicit access needs that require supporting evidence.'),
});

export const checkInput = z.strictObject({ activityId: label, constraints });

// Keep missing evidence distinct from an explicit mismatch so callers can ask for clarification.
const checkStatus = z.enum(['supported', 'conflicting', 'unknown']);
const checkSchema = z.strictObject({
  field: z.enum([
    'ageYears', 'grade', 'participantCount', 'availableMinutes', 'availableMaterials',
    'environment', 'venueCondition', 'accessibilityNeed',
  ]),
  status: checkStatus,
  reason: label,
  condition: label.optional(),
});

export const checkOutput = z.strictObject({
  activityId: label,
  status: z.enum([...checkStatus.options, 'not_found']),
  checks: z.array(checkSchema),
});

export const preferenceField = z.enum([
  'ageYears', 'grade', 'participantCount', 'availableMinutes', 'availableMaterials', 'environment', 'accessibilityNeeds',
]);

export const gameObjective = z.strictObject({
  description: label,
  priority: z.enum(['required', 'preferred']),
  searchTerms: labels.max(8),
});

export const userGameObjective = gameObjective.extend({ userWording: label });

export const candidateInput = searchInput.pick({ name: true }).extend({
  constraints: constraints.omit({ venueConditions: true }),
  preferredFields: z.array(preferenceField).optional(),
  venueConditions: z.record(label, z.record(label, z.boolean())).optional(),
});

export const candidateOutput = z.strictObject({
  candidates: z.array(z.strictObject({
    activity: activitySchema,
    unmetPreferences: labels,
    clarification: z.union([
      z.strictObject({ field: z.literal('venueCondition'), condition: label }),
      z.strictObject({ field: z.literal('participantCount') }),
    ]).optional(),
  })),
  namedGame: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('found'), name: label, blocker: checkSchema.optional() }),
    z.strictObject({ status: z.enum(['not_found', 'ambiguous']), name: label }),
  ]).optional(),
});

export type Activity = z.infer<typeof activitySchema>;
export type Grade = (typeof grades)[number];
export type Check = z.infer<typeof checkSchema>;
