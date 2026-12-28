import type { ChatReply, GameCard } from '@/shared/chat-api-contract';
import type { Activity } from '../tools/catalog-schema';
import type { CatalogGame, CatalogResult } from '../services/catalog-service';
import type { GuidanceResult } from '../rag/guidance-index';

export type SourcedAnswer =
  | { type: 'recommendations'; result: CatalogResult }
  | { type: 'rules'; game: Activity | null }
  | { type: 'unavailable' }
  | { type: 'guidance'; result: GuidanceResult };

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

export function formatSourcedReply(results: SourcedAnswer[]): ChatReply {
  const parts = new Set<string>();
  const cards = new Map<string, GameCard>();
  const guidanceResults = results.flatMap((result) => result.type === 'guidance' ? [result.result] : []);

  for (const result of results) {
    switch (result.type) {
      case 'recommendations': {
        const { games, namedGameIssue, noMatchReason, guidance } = result.result;
        if (guidance) guidanceResults.push(guidance);
        if (namedGameIssue) {
          parts.add(formatNamedGameIssue(namedGameIssue));
        } else if (games.length) {
          parts.add(answerText.matches);
          for (const game of games) {
            const { id } = game.activity;
            cards.set(id, gameCard(game, cards.get(id)?.showInstructions ?? false));
          }
        } else if (noMatchReason?.type === 'noMoreGames') {
          parts.add(answerText.noMoreGames);
        } else {
          const reason = noMatchReason?.type === 'groupFit'
            ? `One candidate was ${noMatchReason.name}. ${noMatchReason.reason}`
            : noMatchReason?.type === 'objectiveFit' ? answerText.objectiveFit : '';
          parts.add(reason ? `${answerText.noMatch} ${reason}` : answerText.noMatch);
        }
        break;
      }
      case 'rules': {
        if (!result.game) {
          parts.add(answerText.whichGame);
          break;
        }
        const { id } = result.game;
        cards.set(id, gameCard({ activity: result.game, fitNotes: cards.get(id)?.fitNotes }, true));
        break;
      }
      case 'unavailable':
        parts.add(answerText.unavailableCatalog);
        break;
      case 'guidance':
        break;
    }
  }

  const guidanceCards: ChatReply['guidance'] = [];
  const citedExcerpts = new Set<string>();
  for (const result of guidanceResults) {
    if (typeof result === 'string') continue;
    const excerpt = `${result.sourceUrl}\n${result.recommendation}`;
    if (citedExcerpts.has(excerpt)) continue;
    citedExcerpts.add(excerpt);
    guidanceCards.push({ action: result.action, sourceTitle: result.guideTitle, sourceUrl: result.sourceUrl });
  }
  if (!guidanceCards.length && guidanceResults.includes('unavailable')) {
    parts.add(answerText.unavailableGuidance);
  }
  if (!parts.size && !cards.size && !guidanceCards.length && guidanceResults.includes('insufficient')) {
    parts.add(answerText.insufficientGuidance);
  }
  return { answer: [...parts].join('\n\n'), games: [...cards.values()], guidance: guidanceCards };
}
