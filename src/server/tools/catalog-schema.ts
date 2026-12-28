import { z } from 'zod';

const label = z.string().trim().min(1);
const labels = z.array(label);
function numberRange(bound: z.ZodNumber) {
  return z.strictObject({ min: bound.nullable(), max: bound.nullable() }).refine(
    ({ min, max }) => (min !== null || max !== null) && (min === null || max === null || min <= max),
    'Give at least one bound, with the minimum no greater than the maximum.',
  );
}
const numericRange = numberRange(z.number().nonnegative());
const countRange = numberRange(z.number().int().positive());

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
  recommendedAge: numericRange.nullable(),
  participantCount: countRange.nullable(),
  durationMinutes: numericRange.nullable(),
  materials: z.array(material).nullable(),
  environments: z.array(venue).nullable(),
  constraints: labels.nullable(),
});

export const gameLookup = z.union([
  z.strictObject({ activityId: label }),
  z.strictObject({ name: label }),
]);
export type GameLookup = z.infer<typeof gameLookup>;
// Omitted constraint fields mean the group has not provided that information.
export const groupConstraints = z.strictObject({
  ageYears: numericRange.optional().describe('Participant ages in years. For a single stated age, use that age for both bounds. Include it even when a headcount is given in the same phrase.'),
  participantCount: countRange.optional().describe('Smallest and largest group size to accommodate.'),
  availableMinutes: numericRange.optional().describe('Play duration window. Max is the time limit. Min is the minimum desired play duration, or null if unspecified.'),
  availableMaterials: labels.optional().describe('Confirmed available equipment. An empty list means none.'),
  environment: requestedVenue.optional(),
});

export const preferenceField = groupConstraints.keyof();

export const gameObjective = z.strictObject({
  description: label,
  priority: z.enum(['required', 'preferred'])
    .describe('Use preferred for developmental and social goals, including learning names and getting acquainted. Use required only for explicit must-have or forbidden conditions, such as no elimination.'),
  searchTerms: labels.max(8),
});

export type Activity = z.infer<typeof activitySchema>;
export type GroupConstraints = z.infer<typeof groupConstraints>;
export type RequestedVenue = z.infer<typeof requestedVenue>;
