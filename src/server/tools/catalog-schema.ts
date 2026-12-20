import { z } from 'zod';

export const grades = ['Pre-K', 'K', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] as const;
const grade = z.enum(grades);
const label = z.string().trim().min(1);
const labels = z.array(label);
const nonnegative = z.number().nonnegative();
function numberRange(bound: z.ZodNumber) {
  return z.strictObject({ min: bound.nullable(), max: bound.nullable() }).refine(
    ({ min, max }) => (min !== null || max !== null) && (min === null || max === null || min <= max),
    'Give at least one bound, with the minimum no greater than the maximum.',
  );
}
const gradeRange = z.strictObject({ min: grade.nullable(), max: grade.nullable() }).refine(
  ({ min, max }) => (min !== null || max !== null)
    && (min === null || max === null || grades.indexOf(min) <= grades.indexOf(max)),
  'Give at least one grade bound, in school order.',
);
const ageRange = numberRange(nonnegative);
const countRange = numberRange(z.number().int().positive());
const minuteRange = numberRange(nonnegative);

const venue = z.enum(['classroom', 'indoor', 'parlor', 'outdoor', 'playground', 'gymnasium', 'seashore']);
const requestedVenue = z.union([venue, z.strictObject({ other: label })])
  .describe('Map synonyms to the catalog venue. Use gymnasium for “gym” and classroom for “in class”. Use other for a setting outside the list.');
const material = z.union([
  label,
  z.strictObject({ label, alternatives: labels.min(2) }),
  z.strictObject({ label, optional: z.literal(true) }),
]);

// A null range is undocumented. A null bound within a range leaves that side open.
export const activitySchema = z.strictObject({
  id: label,
  name: label,
  instructions: label,
  tags: labels,
  recommendedAge: ageRange.nullable(),
  recommendedGrades: gradeRange.nullable(),
  participantCount: countRange.nullable(),
  durationMinutes: minuteRange.nullable(),
  materials: z.array(material).nullable(),
  environments: z.array(venue).nullable(),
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
  ageYears: ageRange.optional().describe('Youngest and oldest participant, in years.'),
  grade: gradeRange.optional().describe('Lowest and highest school grade. Use catalog labels such as Pre-K and K.'),
  participantCount: countRange.optional().describe('Smallest and largest group size to accommodate.'),
  availableMinutes: minuteRange.optional().describe('Play duration window. Max is the time limit. Min is the minimum desired play duration, or null if unspecified.'),
  availableMaterials: labels.optional().describe('Confirmed available equipment. An empty list means none.'),
  environment: requestedVenue.optional(),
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
  excludeActivityIds: labels.optional(),
  preferredFields: z.array(preferenceField).optional(),
  venueConditions: z.record(label, z.record(label, z.boolean())).optional(),
});

export const candidateOutput = z.strictObject({
  candidates: z.array(z.strictObject({
    activity: activitySchema,
    unmetPreferences: labels,
    clarifications: z.strictObject({
      participantCount: z.boolean(),
      venueConditions: labels,
      materials: labels,
    }).optional(),
  })),
  namedGame: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('found'), name: label, blocker: checkSchema.optional() }),
    z.strictObject({ status: z.enum(['not_found', 'ambiguous']), name: label }),
  ]).optional(),
  rejectionExample: z.strictObject({ name: label, blocker: checkSchema }).optional(),
});

export type Activity = z.infer<typeof activitySchema>;
export type Grade = (typeof grades)[number];
export type RequestedVenue = z.infer<typeof requestedVenue>;
export type Check = z.infer<typeof checkSchema>;
