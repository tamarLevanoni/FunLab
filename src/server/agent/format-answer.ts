import type { Activity } from '../tools/catalog-schema';
import type { CatalogGame } from '../services/catalog-service';

// Use fixed English labels, clarification questions, and fallback messages.
export const answerText = {
  matches: 'These games fit the details you provided.',
  noMatch: 'I could not confirm a documented game for those details.',
  countQuestion: 'How many children will play?',
  venueQuestion: 'Can the play area meet this requirement?',
  whichGame: 'Which game would you like the rules for?',
  unavailableGuidance: 'Professional guidance is unavailable right now.',
  insufficientGuidance: 'I couldn’t find a supported answer in the available guides.',
  greeting: 'Tell me about the group and the kind of game you want to play.',
};

// Format the documented game name and rules for the visible transcript.
export function formatGameRules(game: Activity): string {
  return `${game.name}\n${game.instructions}`;
}

// List confirmed matches and explain any unmet preferences.
export function formatGameIdeas(games: CatalogGame[]): string {
  const heading = games.length ? answerText.matches : answerText.noMatch;
  return [heading, ...games.map(({ activity, unmetPreferences }) => [
    formatGameRules(activity),
    unmetPreferences?.length ? `This option may not meet these preferences: ${unmetPreferences.join(', ')}.` : undefined,
  ].filter(Boolean).join('\n'))].join('\n\n');
}
