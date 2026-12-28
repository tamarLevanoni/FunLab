import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { activitySchema, type Activity, type RequestedVenue } from './catalog-schema';
import type { candidateInput, detailsInput, GroupConstraints, preferenceField } from './catalog-schema';

// Missing evidence calls for a check, while a documented conflict can exclude a game.
type Fit = { status: 'supported' | 'conflicting' | 'unknown'; reason: string };
type Check = Fit & { field: z.infer<typeof preferenceField> };
type Range = { min: number | null; max: number | null };
export type Candidate = { activity: Activity; fitNotes: string[] };
type CandidateResult = {
  candidates: Candidate[];
  namedGame?: { status: 'found'; name: string; blocker?: Check } | { status: 'not_found' | 'ambiguous'; name: string };
  rejectionExample?: { name: string; blocker: Check };
};
const catalogSchema = z.array(activitySchema).min(1);
let catalog: Promise<Activity[]> | undefined;

// Share the validated catalog across lookups and allow a later lookup to retry a failed read.
export function readCatalog() {
  catalog ??= loadCatalog().catch((cause: unknown) => {
    catalog = undefined;
    throw new Error('The activity catalog is unavailable.', { cause });
  });
  return catalog;
}

// Read and validate the local catalog, including the uniqueness of activity IDs.
async function loadCatalog(): Promise<Activity[]> {
  const text = await readFile(resolve('data/catalog/activities.json'), 'utf8');
  const activities = catalogSchema.parse(JSON.parse(text));
  if (new Set(activities.map(({ id }) => id)).size !== activities.length) {
    throw new Error('Activity IDs in the catalog must be unique.');
  }
  return activities;
}

function activitiesByName(catalog: Activity[], name: string): Activity[] {
  const query = name.toLowerCase();
  const partial = catalog.filter((activity) => activity.name.toLowerCase().includes(query));
  const exact = partial.filter((activity) => activity.name.toLowerCase() === query);
  return exact.length ? exact : partial;
}

// Resolve an ID or a title that identifies a single documented activity.
export function getActivityDetails(catalog: Activity[], { activityId, name }: z.infer<typeof detailsInput>): Activity | null {
  const matches = name ? activitiesByName(catalog, name) : catalog.filter(({ id }) => id === activityId);
  return matches.length === 1 ? matches[0] : null;
}

function checkRange(range: Range | null, requested: Range, label: string): Fit {
  if (range === null) return { status: 'unknown', reason: `The catalog does not document the ${label} range.` };
  const lowestKnown = requested.min ?? requested.max;
  const highestKnown = requested.max ?? requested.min;
  if (range.min !== null && lowestKnown !== null && lowestKnown < range.min) {
    return { status: 'conflicting', reason: `${lowestKnown} is below the documented ${label} minimum of ${range.min}.` };
  }
  if (range.max !== null && highestKnown !== null && highestKnown > range.max) {
    return { status: 'conflicting', reason: `${highestKnown} exceeds the documented ${label} maximum of ${range.max}.` };
  }
  if ((requested.min === null && range.min !== null) || (requested.max === null && range.max !== null)) {
    return { status: 'unknown', reason: `The documented ${label} range has a limit on the open end of the group’s range.` };
  }
  return { status: 'supported', reason: `The documented ${label} range covers the group’s range.` };
}

function checkDuration(range: Activity['durationMinutes'], { min: shortest, max: limit }: Range): Fit {
  const min = range?.min ?? null;
  const max = range?.max ?? null;
  if (min !== null && limit !== null && limit < min) {
    return { status: 'conflicting', reason: `The activity requires at least ${min} minutes of play.` };
  }
  if (max !== null && shortest !== null && max < shortest) {
    return { status: 'conflicting', reason: `The activity is documented to take at most ${max} minutes.` };
  }
  if (min !== null && max !== null) {
    return { status: 'supported', reason: `The documented ${min}–${max} minute range fits the requested play window.` };
  }
  if (shortest === null && max !== null && limit !== null && max <= limit) {
    return { status: 'supported', reason: `The documented activity takes up to ${max} minutes.` };
  }
  if (limit === null && min !== null && shortest !== null && min >= shortest) {
    return { status: 'supported', reason: `The documented activity takes at least ${min} minutes.` };
  }
  return { status: 'unknown', reason: 'The catalog does not give enough information to confirm the requested play window.' };
}

function requiredMaterials(materials: NonNullable<Activity['materials']>) {
  return materials.flatMap((item) => {
    if (typeof item === 'string') return [{ label: item, choices: [item] }];
    if ('optional' in item) return [];
    return [{ label: item.label, choices: [item.label, ...item.alternatives] }];
  });
}

function materialAmount(text: string) {
  const label = text.toLowerCase();
  const quantity = /^(\d+) (.+)$/.exec(label);
  return quantity ? { item: quantity[2], count: Number(quantity[1]) } : { item: label, count: 1 };
}

function checkMaterials(required: Activity['materials'], available: string[]): Fit {
  if (required === null) return { status: 'unknown', reason: 'The catalog does not document equipment.' };
  const requirements = requiredMaterials(required);
  if (!requirements.length) return { status: 'supported', reason: 'The documented version requires no equipment.' };
  if (!available.length) {
    return { status: 'conflicting', reason: `The documented version requires: ${requirements.map(({ label }) => label).join('; ')}.` };
  }

  const supplies = available.map(materialAmount);
  const unconfirmed = requirements.filter(({ choices }) => !choices.some((choice) => {
    const needed = materialAmount(choice);
    return supplies.some(({ item, count }) => item === needed.item && count >= needed.count);
  }));
  if (unconfirmed.length) {
    return { status: 'unknown', reason: `Could not confirm the listed equipment: ${unconfirmed.map(({ label }) => label).join('; ')}.` };
  }
  return { status: 'supported', reason: 'The available equipment covers the documented list.' };
}

function checkEnvironment(environments: Activity['environments'], environment: RequestedVenue): Fit {
  const label = typeof environment === 'string' ? environment : environment.other;
  if (typeof environment === 'string' && environments?.includes(environment)) {
    return { status: 'supported', reason: `The catalog lists ${environment} as a suitable setting.` };
  }
  return { status: 'unknown', reason: `The catalog does not verify suitability for ${label}.` };
}

export function evaluateActivityConstraints(
  activity: Activity,
  constraints: GroupConstraints,
): Check[] {
  const { ageYears, participantCount, availableMinutes, availableMaterials, environment } = constraints;
  const checks: Check[] = [];

  if (ageYears !== undefined) {
    checks.push({ field: 'ageYears', ...checkRange(activity.recommendedAge, ageYears, 'age') });
  }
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

  return checks;
}

export function findActivityCandidates(
  catalog: Activity[],
  { name, constraints, excludeActivityIds, preferredFields = [] }: z.infer<typeof candidateInput>,
): CandidateResult {
  const preferred = new Set<string>(preferredFields);
  const excluded = new Set(name ? undefined : excludeActivityIds);
  const activities = name ? activitiesByName(catalog, name) : catalog;
  const candidates: Candidate[] = [];
  let namedGame: CandidateResult['namedGame'];
  let closestRejection: { name: string; blockers: Check[] } | undefined;
  if (name) {
    namedGame = activities.length === 1
      ? { status: 'found', name: activities[0].name }
      : { status: activities.length ? 'ambiguous' : 'not_found', name };
  }
  for (const activity of activities) {
    if (excluded.has(activity.id)) continue;
    const fit = checkCandidate(activity, constraints, preferred);
    if ('candidate' in fit) {
      candidates.push(fit.candidate);
    } else if (namedGame?.status === 'found') {
      namedGame.blocker = fit.blockers[0];
    } else if (!name && (!closestRejection || fit.blockers.length < closestRejection.blockers.length)) {
      closestRejection = { name: activity.name, blockers: fit.blockers };
    }
  }
  return {
    candidates,
    namedGame,
    rejectionExample: closestRejection && { name: closestRejection.name, blocker: closestRejection.blockers[0] },
  };
}

function checkCandidate(
  activity: Activity,
  constraints: GroupConstraints,
  preferred: ReadonlySet<string>,
): { candidate: Candidate } | { blockers: Check[] } {
  const checks = evaluateActivityConstraints(activity, constraints);
  const blockers = checks.filter(({ field, status }) => status === 'conflicting' && !preferred.has(field));
  if (blockers.length) return { blockers };

  const fitNotes = checks.filter(({ status }) => status !== 'supported').map(({ reason }) => reason);
  return { candidate: { activity, fitNotes } };
}
