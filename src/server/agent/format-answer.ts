import type { ChatReply, GameCard } from '@/shared/chat-api-contract';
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
  noMatch: 'I couldn’t verify a match in the catalog.',
  countQuestion: 'How many children will play?',
  countExplanation: 'I need the number of players to check whether the group fits the documented size limit.',
  ruleEvidence: 'I couldn’t verify the required goal or way of playing in the rules I checked.',
  venueQuestion: 'Can the play area meet this requirement?',
  whichGame: 'Which game would you like the rules for?',
  unavailableCatalog: 'The activity catalog is unavailable right now.',
  unavailableGuidance: 'Professional guidance is unavailable right now.',
  insufficientGuidance: 'I couldn’t find a supported answer in the available guides.',
};

export function materialLabels(materials: Activity['materials']): string[] | null {
  return materials?.map((item) => typeof item === 'string' ? item : item.label) ?? null;
}

function gameCard({ activity, unmetPreferences = [], guideEvidence }: CatalogGame, showInstructions: boolean): GameCard {
  const { tags, materials, ...details } = activity;
  return { ...details, materials: materialLabels(materials), unmetPreferences, guideEvidence, showInstructions };
}

function formatGuidance(guidance?: Exclude<GuidanceResult, 'insufficient'>): string | undefined {
  if (guidance === undefined) return undefined;
  if (guidance === 'unavailable') return answerText.unavailableGuidance;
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
): ChatReply & Pick<ConversationTurn, 'venueQuestion' | 'searchExplanation'> {
  const parts = new Set<string>();
  let venueQuestion: ConversationTurn['venueQuestion'];
  let searchExplanation: ConversationTurn['searchExplanation'];
  let cards: GameCard[] = [];

  switch (catalog?.type) {
    case 'recommendations': {
      const { games, clarification, namedGameIssue, noMatchReason } = catalog.result;
      searchExplanation = null;
      if (clarification?.field === 'venueCondition') {
        parts.add(`${answerText.venueQuestion} ${clarification.venue.condition}`);
        venueQuestion = { ...clarification.venue, venueRevision };
      } else if (clarification?.field === 'participantCount') {
        parts.add(answerText.countQuestion);
        searchExplanation = answerText.countExplanation;
      } else if (clarification?.field === 'availableMaterials') {
        const equipment = clarification.materials.join('; ');
        parts.add(`Do you have this equipment? ${equipment}`);
        searchExplanation = `A possible match requires this equipment. ${equipment}`;
      } else if (namedGameIssue) {
        searchExplanation = formatNamedGameIssue(namedGameIssue);
        parts.add(searchExplanation);
      } else if (games.length) {
        parts.add(answerText.matches);
        cards = games.map((game) => gameCard(game, false));
      } else {
        if (noMatchReason?.type === 'groupFit') {
          searchExplanation = `One candidate was ${noMatchReason.name}. ${noMatchReason.reason}`;
        } else if (noMatchReason?.type === 'ruleEvidence') {
          searchExplanation = answerText.ruleEvidence;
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

  const guidanceResults = [catalog?.type === 'recommendations' ? catalog.result.guidance : undefined, guidance];
  for (const result of guidanceResults) {
    if (result === 'insufficient') continue;
    const text = formatGuidance(result);
    if (text) parts.add(text);
  }
  if (!parts.size && !cards.length && guidanceResults.includes('insufficient')) {
    parts.add(answerText.insufficientGuidance);
  }
  return { answer: [...parts].join('\n\n'), games: cards, venueQuestion, searchExplanation };
}
