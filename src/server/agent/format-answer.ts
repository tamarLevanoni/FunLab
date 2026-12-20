import type { Activity } from '../tools/catalog-schema';
import type { CatalogGame, CatalogResult } from '../services/catalog-service';
import type { GuidanceResult } from '../rag/guidance-index';
import type { ConversationTurn } from './conversation-state';

export type CatalogAnswer =
  | { type: 'recommendations'; result: CatalogResult }
  | { type: 'rules'; game: Activity | null }
  | { type: 'unavailable' };

// Use fixed English labels, clarification questions, and fallback messages.
const answerText = {
  matches: 'These games fit the details you provided.',
  noMatch: 'I could not confirm a documented game for those details.',
  countQuestion: 'How many children will play?',
  venueQuestion: 'Can the play area meet this requirement?',
  whichGame: 'Which game would you like the rules for?',
  unavailableCatalog: 'The activity catalog is unavailable right now.',
  unavailableGuidance: 'Professional guidance is unavailable right now.',
  insufficientGuidance: 'I couldn’t find a supported answer in the available guides.',
};

// Format the documented game name and rules for the visible transcript.
function formatGameRules(game: Activity): string {
  return `${game.name}\n${game.instructions}`;
}

// List confirmed matches and explain any unmet preferences.
function formatGameIdeas(games: CatalogGame[]): string {
  const heading = games.length ? answerText.matches : answerText.noMatch;
  return [heading, ...games.map(({ activity, unmetPreferences, guideEvidence }) => [
    formatGameRules(activity),
    unmetPreferences?.length ? `This option may not meet these preferences: ${unmetPreferences.join(', ')}.` : undefined,
    guideEvidence ? `Rule supporting the guide recommendation: “${guideEvidence}”` : undefined,
  ].filter(Boolean).join('\n'))].join('\n\n');
}

function formatGuidance(guidance?: GuidanceResult): string | undefined {
  if (guidance === undefined) return undefined;
  if (guidance === 'unavailable') return answerText.unavailableGuidance;
  if (guidance === 'insufficient') return answerText.insufficientGuidance;
  const { guideTitle, headingPath, recommendation } = guidance;
  return `${[guideTitle, ...headingPath].join(' / ')}: “${recommendation}”`;
}

function formatNamedGameIssue(issue: NonNullable<CatalogResult['namedGameIssue']>): string {
  switch (issue.type) {
    case 'not_found':
      return `I could not find a documented game named “${issue.name}”.`;
    case 'ambiguous':
      return `Several games match “${issue.name}”. Which game did you mean?`;
    case 'groupFit':
      return `${issue.name}. ${issue.reason}`;
    case 'ruleEvidence':
      return issue.objective
        ? `${issue.name}. I could not verify the requirement “${issue.objective}” in the documented rules.`
        : `${issue.name}. I could not verify every required goal in the documented rules.`;
  }
}

export function formatSourcedReply(
  catalog: CatalogAnswer | undefined,
  guidance: GuidanceResult | undefined,
  venueRevision: number,
): Omit<ConversationTurn, 'user'> {
  const parts = new Set<string>();
  const reply: Omit<ConversationTurn, 'user' | 'assistant'> = {};

  switch (catalog?.type) {
    case 'recommendations': {
      const { games, clarification, namedGameIssue, guidance: rankingGuidance } = catalog.result;
      if (clarification?.field === 'venueCondition') {
        parts.add(`${answerText.venueQuestion} ${clarification.venue.condition}`);
        reply.venueQuestion = { ...clarification.venue, venueRevision };
      } else if (clarification) parts.add(answerText.countQuestion);
      else if (namedGameIssue) parts.add(formatNamedGameIssue(namedGameIssue));
      else parts.add(formatGameIdeas(games));
      if (games.length) reply.games = games.map(({ activity: { id, name } }) => ({ id, name }));
      const rankingText = formatGuidance(rankingGuidance);
      if (rankingText) parts.add(rankingText);
      break;
    }
    case 'rules':
      parts.add(catalog.game ? formatGameRules(catalog.game) : answerText.whichGame);
      if (catalog.game) reply.games = [{ id: catalog.game.id, name: catalog.game.name }];
      break;
    case 'unavailable':
      parts.add(answerText.unavailableCatalog);
      break;
  }

  const guidanceText = formatGuidance(guidance);
  if (guidanceText) parts.add(guidanceText);
  return { ...reply, assistant: [...parts].join('\n\n') };
}
