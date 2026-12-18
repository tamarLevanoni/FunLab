import type { ActivityRequest } from './conversation-state';

type ExplicitFields = Pick<ActivityRequest, 'ageYears' | 'participantCount' | 'availableMinutes' | 'availableMaterials' | 'environment'>;
type Priority = 'required' | 'preferred';

const smallNumbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const numberWords = new RegExp(`\\b(${smallNumbers.join('|')})\\b`, 'g');
const flexible = /\b(?:ideally|prefer|preferably|if possible|preferred|would be nice|optional|flexible|longer is fine)\b|רצוי|עדיף|אם אפשר/i;

function localPrefix(clause: string, index: number) {
  return clause.slice(0, index).split(/,|\b(?:and|but)\b/).at(-1) ?? '';
}

// Only override the model on unambiguous phrases. Keep other wording in the model's domain.
export function readExplicitGroupDetails(message: string) {
  const text = message.toLowerCase().replace(numberWords, (word) => String(smallNumbers.indexOf(word)));
  const values: ExplicitFields = {};
  const priorities = new Map<keyof ExplicitFields, Priority>();
  const clauses = text.split(/(?<=[.!?;])\s+|\n/);
  const agePhrases = [...text.matchAll(/\b(?:(\d+)\s+)?(\d{1,2})[ -]+years?[ -]+olds?\b/g)];
  if (agePhrases.length === 1) {
    const [phrase, count, age] = agePhrases[0];
    const clause = clauses.find((part) => part.includes(phrase)) ?? phrase;
    const priority = flexible.test(localPrefix(clause, clause.indexOf(phrase))) ? 'preferred' : 'required';
    values.ageYears = Number(age);
    priorities.set('ageYears', priority);
    if (count && Number(count) > 0) {
      values.participantCount = Number(count);
      priorities.set('participantCount', priority);
    }
  }

  const duration = clauses.flatMap((clause) => {
    if (!/\b(?:have|only|at most|no more than|ideally|preferably|limit|budget)\b|יש לנו|לכל היותר|עדיף|רצוי/i.test(clause)) return [];
    return [...clause.matchAll(/\b(\d+(?:\.\d+)?)[ -]*(?:minutes?\b|mins?\b|דקות)/g)].map((match) => {
      const after = clause.slice(match.index + match[0].length);
      const optional = flexible.test(localPrefix(clause, match.index))
        || /^\s*,?\s*(?:but\s+)?(?:longer is fine|we can (?:do|go) longer)/i.test(after);
      return { minutes: Number(match[1]), priority: optional ? 'preferred' as const : 'required' as const };
    });
  });
  if (duration.length === 1) {
    values.availableMinutes = duration[0].minutes;
    priorities.set('availableMinutes', duration[0].priority);
  }

  const noEquipment = /\b(?:we (?:have no|do not have any|don't have any)|with no|without any) (?:equipment|supplies|materials|props)\b|אין לנו ציוד/i;
  const equipmentClause = clauses.find((clause) => noEquipment.test(clause));
  if (equipmentClause) {
    values.availableMaterials = [];
    const optional = flexible.test(localPrefix(equipmentClause, equipmentClause.search(noEquipment)));
    priorities.set('availableMaterials', optional ? 'preferred' : 'required');
  }
  const venues = clauses.flatMap((clause) => Object.entries(venueAliases).flatMap(([venue, pattern]) => {
    const match = pattern.exec(clause);
    if (!match) return [];
    const prefix = localPrefix(clause, match.index);
    if (!/\b(?:in|at|inside|use|prefer)\b/i.test(prefix) && !/^(?:indoors?|outdoors?|outside|בכיתה|בחוץ|בפנים)/i.test(match[0])) return [];
    return [{ venue, priority: flexible.test(prefix) ? 'preferred' as const : 'required' as const }];
  }));
  if (venues.length === 1) {
    values.environment = venues[0].venue;
    priorities.set('environment', venues[0].priority);
  }
  return { values, priorities };
}

const venueAliases: Record<string, RegExp> = {
  classroom: /\bclassroom\b|כיתה|כיתת/i,
  gymnasium: /\bgym(?:nasium)?\b|אולם ספורט/i,
  indoor: /\bindoors?\b|בפנים|בחלל סגור/i,
  outdoor: /\boutdoors?\b|\boutside\b|בחוץ|באוויר הפתוח/i,
  parlor: /\bparlou?r\b|סלון/i,
  playground: /\bplayground\b|מגרש משחקים|גן שעשועים/i,
  seashore: /\b(?:seashore|beach)\b|חוף/i,
};

export function explicitlyMentionsVenue(message: string, venue: string): boolean {
  const name = venue.toLowerCase();
  if (venueAliases[name]?.test(message)) return true;
  const text = ` ${message.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return ['in', 'in a', 'in an', 'in the', 'at', 'at a', 'at the'].some((prefix) => text.includes(` ${prefix} ${name} `));
}

export function mentionsDuration(message: string): boolean {
  return /\b(?:minutes?|mins?|hours?|hrs?|seconds?|secs?|duration)\b|דקות|שעות|שניות|זמן/i.test(message);
}
