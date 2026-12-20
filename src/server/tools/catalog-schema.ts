import { z } from 'zod';

const label = z.string().trim().min(1);
const labels = z.array(label);
const nonnegative = z.number().nonnegative();
function numberRange(bound: z.ZodNumber) {
  return z.strictObject({ min: bound.nullable(), max: bound.nullable() }).refine(
    ({ min, max }) => (min !== null || max !== null) && (min === null || max === null || min <= max),
    'Give at least one bound, with the minimum no greater than the maximum.',
  );
}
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
  ageYears: ageRange.optional().describe('Participant ages in years. For a single stated age, use that age for both bounds. Include it even when a headcount is given in the same phrase.'),
  participantCount: countRange.optional().describe('Smallest and largest group size to accommodate.'),
  availableMinutes: minuteRange.optional().describe('Play duration window. Max is the time limit. Min is the minimum desired play duration, or null if unspecified.'),
  availableMaterials: labels.optional().describe('Confirmed available equipment. An empty list means none.'),
  environment: requestedVenue.optional(),
});

export const checkInput = z.strictObject({ activityId: label, constraints });

// Keep missing evidence distinct from an explicit mismatch so callers can ask for clarification.
const checkStatus = z.enum(['supported', 'conflicting', 'unknown']);
const checkSchema = z.strictObject({
  field: z.enum([
    'ageYears', 'participantCount', 'availableMinutes', 'availableMaterials', 'environment',
  ]),
  status: checkStatus,
  reason: label,
});

export const checkOutput = z.strictObject({
  activityId: label,
  status: z.enum([...checkStatus.options, 'not_found']),
  checks: z.array(checkSchema),
});

export const preferenceField = z.enum([
  'ageYears', 'participantCount', 'availableMinutes', 'availableMaterials', 'environment',
]);

export const gameObjective = z.strictObject({
  description: label,
  priority: z.enum(['required', 'preferred'])
    .describe('Use required for a condition a game must meet. Use preferred for a quality that improves the ranking.'),
  searchTerms: labels.max(8),
});

export const candidateInput = searchInput.pick({ name: true }).extend({
  constraints,
  excludeActivityIds: labels.optional(),
  preferredFields: z.array(preferenceField).optional(),
});

export const candidateOutput = z.strictObject({
  candidates: z.array(z.strictObject({
    activity: activitySchema,
    fitNotes: labels,
  })),
  namedGame: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('found'), name: label, blocker: checkSchema.optional() }),
    z.strictObject({ status: z.enum(['not_found', 'ambiguous']), name: label }),
  ]).optional(),
  rejectionExample: z.strictObject({ name: label, blocker: checkSchema }).optional(),
});

export type Activity = z.infer<typeof activitySchema>;
export type RequestedVenue = z.infer<typeof requestedVenue>;
export type Check = z.infer<typeof checkSchema>;
