import type { Passage } from '../rag/chunking';
import type { Activity } from '../tools/catalog-schema';

// Use fixed English labels, clarification questions, and fallback messages.
export const answerText = {
  matches: 'These games fit the details you provided.',
  ideas: 'Here are some ideas. The catalog leaves some requirements unconfirmed.',
  noMatch: 'I could not confirm a documented game for those details.',
  countQuestion: 'How many children will play?',
  venueQuestion: 'Can the play area meet this requirement?',
  whichGame: 'Which game would you like the rules for?',
  guidance: 'Guidance from',
  unavailableGuidance: 'Professional guidance is unavailable right now.',
  insufficientGuidance: 'The retrieved guides do not provide a tip for this situation.',
  greeting: 'Tell me about the group and the kind of game you want to play.',
};

// Format the documented game name and rules for the visible transcript.
export function formatGameRules(game: Activity): string {
  return `${game.name}\n${game.instructions}`;
}

// Label confirmed matches and provisional ideas before listing the documented rules.
export function formatGameIdeas(games: Activity[], confirmed: boolean): string {
  const heading = games.length ? (confirmed ? answerText.matches : answerText.ideas) : answerText.noMatch;
  return [heading, ...games.map(formatGameRules)].join('\n\n');
}

// Attribute a verbatim passage or a grounded tip to its guide and heading path.
export function formatGuidance(passage: Passage, text = passage.text): string {
  return `${answerText.guidance} ${passage.guideTitle}\n${passage.headingPath.join(' / ')}\n\n${text}`;
}
