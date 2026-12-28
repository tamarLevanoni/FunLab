import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { requiredMaterials } from './catalog-materials';
import { activitySchema, preferenceField, type Activity, type GameLookup, type GroupConstraints, type RequestedVenue } from './catalog-schema';

type FitIssue = { reason: string; conflict?: true };
type Range = { min: number | null; max: number | null };
export type Candidate = { activity: Activity; fitNotes: string[] };
export const noMatch = 'I couldn’t verify a match in the catalog.';
export const noMoreGames = 'I couldn’t verify any more games that fit the details you provided.';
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

export async function findGameRules(game: GameLookup): Promise<Activity | null> {
  const catalog = await readCatalog();
  if ('activityId' in game) return catalog.find(({ id }) => id === game.activityId) ?? null;
  const matches = activitiesByName(catalog, game.name);
  return matches.length === 1 ? matches[0] : null;
}

function checkRange(range: Range | null, requested: Range, label: string): FitIssue | undefined {
  if (range === null) return { reason: `The catalog does not document the ${label} range.` };
  const lowestKnown = requested.min ?? requested.max;
  const highestKnown = requested.max ?? requested.min;
  if (range.min !== null && lowestKnown !== null && lowestKnown < range.min) {
    return { conflict: true, reason: `${lowestKnown} is below the documented ${label} minimum of ${range.min}.` };
  }
  if (range.max !== null && highestKnown !== null && highestKnown > range.max) {
    return { conflict: true, reason: `${highestKnown} exceeds the documented ${label} maximum of ${range.max}.` };
  }
  if ((requested.min === null && range.min !== null) || (requested.max === null && range.max !== null)) {
    return { reason: `The documented ${label} range has a limit on the open end of the group’s range.` };
  }
}

function checkDuration(range: Activity['durationMinutes'], { min: shortest, max: limit }: Range): FitIssue | undefined {
  const min = range?.min ?? null;
  const max = range?.max ?? null;
  if (min !== null && limit !== null && limit < min) {
    return { conflict: true, reason: `The activity requires at least ${min} minutes of play.` };
  }
  if (max !== null && shortest !== null && max < shortest) {
    return { conflict: true, reason: `The activity is documented to take at most ${max} minutes.` };
  }
  if (min !== null && max !== null
    || shortest === null && max !== null && limit !== null && max <= limit
    || limit === null && min !== null && shortest !== null && min >= shortest) {
    return;
  }
  return { reason: 'The catalog does not give enough information to confirm the requested play window.' };
}

function materialAmount(text: string) {
  const label = text.toLowerCase();
  const quantity = /^(\d+) (.+)$/.exec(label);
  return quantity ? { item: quantity[2], count: Number(quantity[1]) } : { item: label, count: 1 };
}

function checkMaterials(required: Activity['materials'], available: string[]): FitIssue | undefined {
  if (required === null) return { reason: 'The catalog does not document equipment.' };
  const requirements = requiredMaterials(required);
  if (!requirements.length) return;
  if (!available.length) {
    return { conflict: true, reason: `The documented version requires: ${requirements.map(({ label }) => label).join('; ')}.` };
  }

  const supplies = available.map(materialAmount);
  const unconfirmed = requirements.filter(({ choices }) => !choices.some((choice) => {
    const needed = materialAmount(choice);
    return supplies.some(({ item, count }) => item === needed.item && count >= needed.count);
  }));
  if (unconfirmed.length) {
    return { reason: `Could not confirm the listed equipment: ${unconfirmed.map(({ label }) => label).join('; ')}.` };
  }
}

function checkEnvironment(environments: Activity['environments'], environment: RequestedVenue): FitIssue | undefined {
  const label = typeof environment === 'string' ? environment : environment.other;
  if (typeof environment === 'string' && environments?.includes(environment)) return;
  return { reason: `The catalog does not verify suitability for ${label}.` };
}

type PreferenceField = z.infer<typeof preferenceField>;

export function findActivityCandidates(
  catalog: Activity[],
  { name, constraints, excludeActivityIds, preferredFields }: {
    name?: string;
    constraints: GroupConstraints;
    excludeActivityIds: string[];
    preferredFields?: PreferenceField[];
  },
): { candidates: Candidate[]; message?: string } {
  const preferred = new Set(preferredFields);
  const excluded = new Set(name ? undefined : excludeActivityIds);
  const activities = name ? activitiesByName(catalog, name) : catalog;
  if (name && activities.length !== 1) {
    return { candidates: [], message: activities.length
      ? `Several games match “${name}”. Which game did you mean?`
      : `I could not find a documented game named “${name}”.` };
  }

  const candidates: Candidate[] = [];
  let closestRejection: { name: string; blockers: string[] } | undefined;
  for (const activity of activities) {
    if (excluded.has(activity.id)) continue;
    const { fitNotes, blockers } = checkCandidate(activity, constraints, preferred);
    if (!blockers.length) {
      candidates.push({ activity, fitNotes });
    } else if (!closestRejection || blockers.length < closestRejection.blockers.length) {
      closestRejection = { name: activity.name, blockers };
    }
  }
  if (candidates.length) return { candidates };
  if (excluded.size) return { candidates, message: noMoreGames };
  if (!closestRejection) return { candidates, message: noMatch };
  const reason = `${closestRejection.name}. ${closestRejection.blockers[0]}`;
  return { candidates, message: name ? reason : `${noMatch} One candidate was ${reason}` };
}

function checkCandidate(
  activity: Activity,
  { ageYears, participantCount, availableMinutes, availableMaterials, environment }: GroupConstraints,
  preferred: ReadonlySet<PreferenceField>,
) {
  const issues: Record<PreferenceField, FitIssue | undefined> = {
    ageYears: ageYears && checkRange(activity.recommendedAge, ageYears, 'age'),
    participantCount: participantCount && checkRange(activity.participantCount, participantCount, 'group size'),
    availableMinutes: availableMinutes && checkDuration(activity.durationMinutes, availableMinutes),
    availableMaterials: availableMaterials && checkMaterials(activity.materials, availableMaterials),
    environment: environment && checkEnvironment(activity.environments, environment),
  };
  const fitNotes: string[] = [];
  const blockers: string[] = [];
  for (const field of preferenceField.options) {
    const issue = issues[field];
    if (!issue) continue;
    if (issue.conflict && !preferred.has(field)) blockers.push(issue.reason);
    else fitNotes.push(issue.reason);
  }
  return { fitNotes, blockers };
}
