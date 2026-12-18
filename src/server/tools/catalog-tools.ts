import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { activitySchema, grades, type Activity, type Check, type Grade } from './catalog-schema';
import type { candidateInput, candidateOutput, checkInput, checkOutput, detailsOutput, searchInput, searchOutput } from './catalog-schema';

type Fit = Pick<Check, 'status' | 'reason'>;
type Bound = number | Grade;
type Range<T> = { min: T | null; max: T | null } | null;
const catalogSchema = z.array(activitySchema).min(1);

// Read and validate the local catalog, including the uniqueness of activity IDs.
export async function loadCatalog(): Promise<Activity[]> {
  const text = await readFile(resolve('data/catalog/activities.json'), 'utf8');
  const activities = catalogSchema.parse(JSON.parse(text));
  if (new Set(activities.map(({ id }) => id)).size !== activities.length) {
    throw new Error('Activity IDs in the catalog must be unique.');
  }
  return activities;
}

// Find candidates by name and exact tags while keeping tool results small.
export function searchActivities(
  catalog: Activity[],
  { name, tags = [], limit = 10 }: z.infer<typeof searchInput>,
): z.infer<typeof searchOutput> {
  const query = name?.toLowerCase() ?? '';
  const requestedTags = tags.map((tag) => tag.toLowerCase());
  const candidates = catalog.filter((activity) => matchesSearch(activity, query, requestedTags));
  // Rank an exact name match before partial matches, then order by name and ID.
  candidates.sort((left, right) => (
    Number(right.name.toLowerCase() === query) - Number(left.name.toLowerCase() === query)
    || left.name.localeCompare(right.name, 'en') || left.id.localeCompare(right.id, 'en')
  ));
  return { activities: candidates.slice(0, limit).map(({ id, name, tags }) => ({ id, name, tags })) };
}

function matchesSearch(activity: Activity, name: string, tags: string[]) {
  return activity.name.toLowerCase().includes(name)
    && tags.every((tag) => activity.tags.some((activityTag) => activityTag.toLowerCase() === tag));
}

// Resolve a stable ID to its full record, preserving undocumented fields as null.
export function getActivityDetails(catalog: Activity[], activityId: string): z.infer<typeof detailsOutput> {
  const activity = catalog.find(({ id }) => id === activityId) ?? null;
  return { status: activity ? 'found' : 'not_found', activity };
}

// Compare numeric limits directly and use the school sequence for grade labels.
function order(value: Bound): number {
  return typeof value === 'number' ? value : grades.indexOf(value);
}

// Check a value against documented bounds without assuming a missing bound is open-ended.
function checkRange<T extends Bound>(range: Range<T>, value: T): Fit {
  if (range?.min != null && order(value) < order(range.min)) {
    return { status: 'conflicting', reason: `${value} is below the documented minimum of ${range.min}.` };
  }
  if (range?.max != null && order(value) > order(range.max)) {
    return { status: 'conflicting', reason: `${value} exceeds the documented maximum of ${range.max}.` };
  }
  if (range?.min == null || range.max == null) {
    return { status: 'unknown', reason: 'The catalog does not document both bounds.' };
  }
  return { status: 'supported', reason: `${value} is within the documented range of ${range.min} to ${range.max}.` };
}

// Compare the time budget with the full documented play duration.
function checkDuration(range: Activity['durationMinutes'], minutes: number): Fit {
  if (range?.min != null && minutes < range.min) {
    return { status: 'conflicting', reason: `The activity requires at least ${range.min} minutes of play.` };
  }
  if (range?.max != null && minutes >= range.max) {
    return { status: 'supported', reason: `The documented activity takes up to ${range.max} minutes.` };
  }
  return { status: 'unknown', reason: `The catalog cannot confirm the activity fits in ${minutes} minutes.` };
}

// Check equipment while leaving compound requirements unresolved when names differ.
function checkMaterials(required: Activity['materials'], available: string[]): Fit {
  if (required === null) return { status: 'unknown', reason: 'The catalog does not document equipment.' };
  if (!required.length) return { status: 'supported', reason: 'The documented version requires no equipment.' };
  if (!available.length) return { status: 'conflicting', reason: `The documented version requires: ${required.join('; ')}.` };

  const supplies = new Set(available.map((item) => item.toLowerCase()));
  const unconfirmed = required.filter((item) => !supplies.has(item.toLowerCase()));
  if (unconfirmed.length) {
    return { status: 'unknown', reason: `Could not confirm the listed equipment: ${unconfirmed.join('; ')}.` };
  }
  return { status: 'supported', reason: 'The available equipment covers the documented list.' };
}

// Verify a venue only when the catalog explicitly lists that setting.
function checkEnvironment(environments: Activity['environments'], environment: string): Fit {
  if (environments?.some((venue) => venue.toLowerCase() === environment.toLowerCase())) {
    return { status: 'supported', reason: `The catalog lists ${environment} as a suitable setting.` };
  }
  return { status: 'unknown', reason: `The catalog does not verify suitability for ${environment}.` };
}

// Interpret an explicit answer about one documented venue condition.
function checkVenueCondition(condition: string, confirmed: boolean | undefined): Check {
  const field = 'venueCondition';
  if (confirmed === true) return { field, condition, status: 'supported', reason: 'The group confirmed this requirement.' };
  if (confirmed === false) return { field, condition, status: 'conflicting', reason: 'The group reported this requirement cannot be met.' };
  return { field, condition, status: 'unknown', reason: 'Confirm whether the group can meet this documented requirement.' };
}

// Verify supplied group limits and surface documented venue conditions that still need an answer.
export function checkActivityConstraints(
  catalog: Activity[],
  { activityId, constraints }: z.infer<typeof checkInput>,
): z.infer<typeof checkOutput> {
  const { activity } = getActivityDetails(catalog, activityId);
  if (!activity) return { activityId, status: 'not_found', checks: [] };
  return evaluateActivityConstraints(activity, constraints);
}

function evaluateActivityConstraints(activity: Activity, constraints: z.infer<typeof checkInput>['constraints']): z.infer<typeof checkOutput> {
  const { ageYears, grade, participantCount, availableMinutes, availableMaterials, environment,
    venueConditions = {}, accessibilityNeeds = [] } = constraints;
  const checks: Check[] = [];

  if (ageYears !== undefined) checks.push({ field: 'ageYears', ...checkRange(activity.recommendedAge, ageYears) });
  if (grade !== undefined) checks.push({ field: 'grade', ...checkRange(activity.recommendedGrades, grade) });
  if (participantCount !== undefined) {
    checks.push({ field: 'participantCount', ...checkRange(activity.participantCount, participantCount) });
  }
  if (availableMinutes !== undefined) {
    checks.push({ field: 'availableMinutes', ...checkDuration(activity.durationMinutes, availableMinutes) });
  }
  if (availableMaterials !== undefined) {
    checks.push({ field: 'availableMaterials', ...checkMaterials(activity.materials, availableMaterials) });
  }
  if (environment !== undefined) checks.push({ field: 'environment', ...checkEnvironment(activity.environments, environment) });

  // Check every documented venue requirement, including those the group still needs to confirm.
  const documentedConditions = new Set(activity.constraints ?? []);
  for (const condition of documentedConditions) {
    checks.push(checkVenueCondition(condition, Object.hasOwn(venueConditions, condition) ? venueConditions[condition] : undefined));
  }
  for (const condition of Object.keys(venueConditions)) {
    if (!documentedConditions.has(condition)) {
      checks.push({ field: 'venueCondition', condition, status: 'unknown', reason: 'This condition is not documented for the activity.' });
    }
  }
  for (const condition of accessibilityNeeds) {
    checks.push({ field: 'accessibilityNeed', condition, status: 'unknown', reason: 'The catalog has no structured evidence for this access need.' });
  }

  // Any conflict rules out a match. Confirmation requires at least one check and support for all of them.
  const status = checks.some((check) => check.status === 'conflicting') ? 'conflicting'
    : checks.length && checks.every((check) => check.status === 'supported') ? 'supported' : 'unknown';
  return { activityId: activity.id, status, checks };
}

const preferenceLabels: Record<string, string> = {
  ageYears: 'the preferred age',
  grade: 'the preferred grade',
  participantCount: 'the preferred group size',
  availableMinutes: 'the preferred duration',
  availableMaterials: 'the equipment preference',
  environment: 'the preferred setting',
  accessibilityNeed: 'the accessibility preference',
};

// Check the full catalog before narrowing the list. Ask about a game only if the group can resolve its outstanding checks.
export function findActivityCandidates(
  catalog: Activity[],
  { name, tags = [], constraints, preferredFields = [], venueConditions }: z.infer<typeof candidateInput>,
): z.infer<typeof candidateOutput> {
  const preferred = new Set<string>(preferredFields.map((field) => field === 'accessibilityNeeds' ? 'accessibilityNeed' : field));
  const requestedName = name?.toLowerCase() ?? '';
  const requestedTags = tags.map((tag) => tag.toLowerCase());
  const exactName = requestedName && catalog.some((activity) => activity.name.toLowerCase() === requestedName);
  const candidates: z.infer<typeof candidateOutput>['candidates'] = [];
  for (const activity of catalog) {
    if (exactName && activity.name.toLowerCase() !== requestedName) continue;
    if (!matchesSearch(activity, requestedName, requestedTags)) continue;
    const { checks } = evaluateActivityConstraints(activity, {
      ...constraints,
      venueConditions: venueConditions?.[activity.id],
    });
    const required = checks.filter((check) => !preferred.has(check.field));
    if (required.some((check) => check.status === 'conflicting')) continue;

    const countRange = activity.participantCount;
    if (constraints.participantCount === undefined && countRange?.min != null && countRange.max != null) {
      required.push({ field: 'participantCount', status: 'unknown', reason: 'The game specifies a group size range.' });
    }

    const unknown = required.filter((check) => check.status === 'unknown');
    const addressable = unknown.flatMap((check): NonNullable<z.infer<typeof candidateOutput>['candidates'][number]['clarification']>[] => {
      if (check.field === 'participantCount' && constraints.participantCount === undefined) return [{ field: 'participantCount' }];
      if (check.field === 'venueCondition' && check.condition && activity.constraints?.includes(check.condition)) {
        return [{ field: 'venueCondition', condition: check.condition }];
      }
      return [];
    });
    if (unknown.length !== addressable.length) continue;

    const unmetPreferences = [...new Set(checks.filter((check) => preferred.has(check.field) && check.status !== 'supported')
      .map((check) => check.condition ?? preferenceLabels[check.field]))];
    candidates.push({
      activity,
      fit: { activityId: activity.id, status: unknown.length ? 'unknown' : 'supported', checks: required },
      unmetPreferences,
      clarification: addressable.find(({ field }) => field === 'participantCount') ?? addressable[0],
    });
  }
  return { candidates };
}
