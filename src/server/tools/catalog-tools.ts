import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { activitySchema, grades, type Activity, type Check, type Grade } from './catalog-schema';
import type { candidateInput, candidateOutput, checkInput, checkOutput, detailsInput, detailsOutput, searchInput, searchOutput } from './catalog-schema';

type Fit = Pick<Check, 'status' | 'reason'>;
type Bound = number | Grade;
type Range<T> = { min: T | null; max: T | null } | null;
type Candidate = z.infer<typeof candidateOutput>['candidates'][number];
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

function activitiesByName(catalog: Activity[], name: string): Activity[] {
  const query = name.toLowerCase();
  const partial = catalog.filter((activity) => activity.name.toLowerCase().includes(query));
  const exact = partial.filter((activity) => activity.name.toLowerCase() === query);
  return exact.length ? exact : partial;
}

// Resolve an ID or a title that identifies a single documented activity.
export function getActivityDetails(catalog: Activity[], { activityId, name }: z.infer<typeof detailsInput>): z.infer<typeof detailsOutput> {
  const matches = name ? activitiesByName(catalog, name) : catalog.filter(({ id }) => id === activityId);
  const activity = matches.length === 1 ? matches[0] : null;
  return { status: activity ? 'found' : 'not_found', activity };
}

// Compare numeric limits directly and use the school sequence for grade labels.
function order(value: Bound): number {
  return typeof value === 'number' ? value : grades.indexOf(value);
}

// Check a value against documented bounds without assuming a missing bound is open-ended.
function checkRange<T extends Bound>(range: Range<T>, value: T, label: string): Fit {
  if (range?.min != null && order(value) < order(range.min)) {
    return { status: 'conflicting', reason: `${value} is below the documented ${label} minimum of ${range.min}.` };
  }
  if (range?.max != null && order(value) > order(range.max)) {
    return { status: 'conflicting', reason: `${value} exceeds the documented ${label} maximum of ${range.max}.` };
  }
  if (range?.min == null || range.max == null) {
    return { status: 'unknown', reason: `The catalog does not document a complete ${label} range.` };
  }
  return { status: 'supported', reason: `${value} is within the documented range of ${range.min} to ${range.max}.` };
}

function checkDuration(range: Activity['durationMinutes'], minutes: number): Fit {
  const min = range?.min;
  const max = range?.max;
  if (min != null && minutes < min) {
    return { status: 'conflicting', reason: `The activity requires at least ${min} minutes of play.` };
  }
  if (max != null && minutes >= max) {
    return { status: 'supported', reason: `The documented activity takes up to ${max} minutes.` };
  }
  if (min != null && max != null) {
    return { status: 'supported', reason: `${minutes} minutes is within the documented ${min}–${max} minute range.` };
  }
  const documented = max == null ? 'The catalog does not give a maximum play time'
    : `The game can take up to ${max} minutes`;
  return { status: 'unknown', reason: `${documented}, so I cannot confirm it fits in ${minutes} minutes.` };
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
  if (confirmed === false) {
    return { field, condition, status: 'conflicting', reason: `The play area needs ${condition}, which you said it does not have.` };
  }
  return { field, condition, status: 'unknown', reason: 'Confirm whether the group can meet this documented requirement.' };
}

// Verify supplied group limits and surface documented venue conditions that still need an answer.
export function checkActivityConstraints(
  catalog: Activity[],
  { activityId, constraints }: z.infer<typeof checkInput>,
): z.infer<typeof checkOutput> {
  const { activity } = getActivityDetails(catalog, { activityId });
  if (!activity) return { activityId, status: 'not_found', checks: [] };
  const checks = evaluateActivityConstraints(activity, constraints);
  const status = checks.some((check) => check.status === 'conflicting') ? 'conflicting'
    : checks.length && checks.every((check) => check.status === 'supported') ? 'supported' : 'unknown';
  return { activityId, status, checks };
}

function evaluateActivityConstraints(activity: Activity, constraints: z.infer<typeof checkInput>['constraints']): Check[] {
  const { ageYears, grade, participantCount, availableMinutes, availableMaterials, environment,
    venueConditions = {}, accessibilityNeeds = [] } = constraints;
  const checks: Check[] = [];

  if (ageYears !== undefined) checks.push({ field: 'ageYears', ...checkRange(activity.recommendedAge, ageYears, 'age') });
  if (grade !== undefined) checks.push({ field: 'grade', ...checkRange(activity.recommendedGrades, grade, 'grade') });
  if (participantCount !== undefined) {
    checks.push({ field: 'participantCount', ...checkRange(activity.participantCount, participantCount, 'group size') });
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
    checks.push({ field: 'accessibilityNeed', condition, status: 'unknown', reason: `The catalog cannot verify this access need: ${condition}.` });
  }

  return checks;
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
  { name, constraints, preferredFields = [], venueConditions }: z.infer<typeof candidateInput>,
): z.infer<typeof candidateOutput> {
  const preferred = new Set<string>(preferredFields.map((field) => field === 'accessibilityNeeds' ? 'accessibilityNeed' : field));
  const activities = name ? activitiesByName(catalog, name) : catalog;
  const candidates: Candidate[] = [];
  let namedGame: z.infer<typeof candidateOutput>['namedGame'];
  if (name) {
    namedGame = activities.length === 1
      ? { status: 'found', name: activities[0].name }
      : { status: activities.length ? 'ambiguous' : 'not_found', name };
  }
  for (const activity of activities) {
    const fit = checkCandidate(activity, {
      ...constraints,
      venueConditions: venueConditions?.[activity.id],
    }, preferred);
    if ('candidate' in fit) candidates.push(fit.candidate);
    else if (namedGame?.status === 'found') namedGame.blocker = fit.blocker;
  }
  return { candidates, namedGame };
}

function checkCandidate(
  activity: Activity,
  constraints: z.infer<typeof checkInput>['constraints'],
  preferred: ReadonlySet<string>,
): { candidate: Candidate } | { blocker: Check } {
  const checks = evaluateActivityConstraints(activity, constraints);
  const required = checks.filter(({ field }) => !preferred.has(field));
  const conflict = required.find(({ status }) => status === 'conflicting');
  if (conflict) return { blocker: conflict };

  const unknown = required.filter(({ status }) => status === 'unknown');
  const blocker = unknown.find(({ field, condition }) => field !== 'venueCondition' || !condition || !activity.constraints?.includes(condition));
  if (blocker) return { blocker };

  const countRange = activity.participantCount;
  const venueCondition = unknown[0]?.condition;
  let clarification: Candidate['clarification'];
  if (constraints.participantCount === undefined && countRange?.min != null && countRange.max != null) {
    clarification = { field: 'participantCount' };
  } else if (venueCondition) {
    clarification = { field: 'venueCondition', condition: venueCondition };
  }

  const unmetPreferences = [...new Set(checks.filter(({ field, status }) => preferred.has(field) && status !== 'supported')
    .map(({ field, condition }) => condition ?? preferenceLabels[field]))];
  return { candidate: { activity, unmetPreferences, clarification } };
}
