import type { ChatReply, GameCard } from '@/shared/chat-api-contract';
import type { Activity } from '../tools/catalog-schema';
import type { CatalogGame, CatalogResult } from '../services/catalog-service';
import type { GuidanceResult } from '../rag/guidance-index';
import type { ConversationTurn } from './conversation-state';

export type CatalogAnswer =
  | { type: 'recommendations'; result: CatalogResult }
  | { type: 'rules'; game: Activity | null }
  | { type: 'unavailable' };

// Use fixed English labels and fallback messages.
const answerText = {
  matches: 'These games look like a good fit.',
  noMatch: 'I couldn’t verify a match in the catalog.',
  noMoreGames: 'I couldn’t verify any more games that fit the details you provided.',
  objectiveFit: 'The documented rules conflict with a required way to play.',
  whichGame: 'Which game would you like the rules for?',
  unavailableCatalog: 'The activity catalog is unavailable right now.',
  unavailableGuidance: 'Professional guidance is unavailable right now.',
  insufficientGuidance: 'I couldn’t find a supported answer in the available guides.',
};

export function materialLabels(materials: Activity['materials']): string[] | null {
  return materials?.map((item) => typeof item === 'string' ? item : item.label) ?? null;
}

function gameCard({ activity, fitNotes = [] }: CatalogGame, showInstructions: boolean): GameCard {
  const { tags, materials, ...details } = activity;
  return { ...details, materials: materialLabels(materials), fitNotes, showInstructions };
}

function formatNamedGameIssue(issue: NonNullable<CatalogResult['namedGameIssue']>): string {
  switch (issue.type) {
    case 'not_found':
      return `I could not find a documented game named “${issue.name}”.`;
    case 'ambiguous':
      return `Several games match “${issue.name}”. Which game did you mean?`;
    case 'groupFit':
      return `${issue.name}. ${issue.reason}`;
    case 'objectiveFit':
      return `${issue.name}. ${answerText.objectiveFit}`;
  }
}

export function formatSourcedReply(
  catalog: CatalogAnswer | undefined,
  guidance: GuidanceResult | undefined,
): ChatReply & Pick<ConversationTurn, 'searchExplanation'> {
  const parts = new Set<string>();
  let searchExplanation: ConversationTurn['searchExplanation'];
  let cards: GameCard[] = [];

  switch (catalog?.type) {
    case 'recommendations': {
      const { games, namedGameIssue, noMatchReason } = catalog.result;
      searchExplanation = null;
      if (namedGameIssue) {
        searchExplanation = formatNamedGameIssue(namedGameIssue);
        parts.add(searchExplanation);
      } else if (games.length) {
        parts.add(answerText.matches);
        cards = games.map((game) => gameCard(game, false));
      } else if (noMatchReason?.type === 'noMoreGames') {
        parts.add(answerText.noMoreGames);
      } else {
        if (noMatchReason?.type === 'groupFit') {
          searchExplanation = `One candidate was ${noMatchReason.name}. ${noMatchReason.reason}`;
        } else if (noMatchReason?.type === 'objectiveFit') {
          searchExplanation = answerText.objectiveFit;
        }
        parts.add([answerText.noMatch, searchExplanation].filter(Boolean).join(' '));
      }
      break;
    }
    case 'rules':
      if (catalog.game) cards = [gameCard({ activity: catalog.game }, true)];
      else parts.add(answerText.whichGame);
      break;
    case 'unavailable':
      parts.add(answerText.unavailableCatalog);
      break;
  }

  const guidanceResults = [guidance, catalog?.type === 'recommendations' ? catalog.result.guidance : undefined];
  const guidanceCards: ChatReply['guidance'] = [];
  const citedExcerpts = new Set<string>();
  for (const result of guidanceResults) {
    if (!result || typeof result === 'string') continue;
    const excerpt = `${result.sourceUrl}\n${result.recommendation}`;
    if (citedExcerpts.has(excerpt)) continue;
    citedExcerpts.add(excerpt);
    guidanceCards.push({ action: result.action, sourceTitle: result.guideTitle, sourceUrl: result.sourceUrl });
  }
  if (!guidanceCards.length && guidanceResults.includes('unavailable')) {
    parts.add(answerText.unavailableGuidance);
  }
  if (!parts.size && !cards.length && !guidanceCards.length && guidanceResults.includes('insufficient')) {
    parts.add(answerText.insufficientGuidance);
  }
  return { answer: [...parts].join('\n\n'), games: cards, guidance: guidanceCards, searchExplanation };
}
