import type { ChatReply, GameCard } from '@/shared/chat-api-contract';
import { guidanceCardKey, maxGamesPerReply } from '../../shared/chat-cards';
import type { GuidanceResult } from '../rag/guidance-index';
import type { CatalogResult } from '../services/catalog-service';
import { materialLabels } from '../tools/catalog-materials';
import type { Activity } from '../tools/catalog-schema';

export type SourcedAnswer =
  | { type: 'recommendations'; result: CatalogResult }
  | { type: 'rules'; game: Activity | null }
  | { type: 'guidance'; result: GuidanceResult }
  | { type: 'unavailable' };

function gameCard({ tags, materials, ...details }: Activity, fitNotes: string[], showInstructions: boolean) {
  return { ...details, materials: materialLabels(materials), fitNotes, showInstructions };
}

export function formatReply(results: SourcedAnswer[]): ChatReply {
  const parts = new Set<string>();
  const games = new Map<string, GameCard>();
  const tips = results.flatMap((result) => result.type === 'guidance' ? [result.result] : []);
  for (const result of results) {
    if (result.type === 'recommendations') {
      const { games: matches, message, guidance } = result.result;
      parts.add(message ?? 'These games look like a good fit.');
      if (guidance) tips.push(guidance);
      for (const { activity, fitNotes } of matches) {
        games.set(activity.id, gameCard(activity, fitNotes, games.get(activity.id)?.showInstructions ?? false));
      }
    } else if (result.type === 'rules') {
      const { game } = result;
      if (game) games.set(game.id, gameCard(game, games.get(game.id)?.fitNotes ?? [], true));
      else parts.add('Which game would you like the rules for?');
    } else if (result.type === 'unavailable') {
      parts.add('The activity catalog is unavailable right now.');
    }
  }

  const guidance = new Map<string, ChatReply['guidance'][number]>();
  for (const tip of tips) {
    if (typeof tip === 'string') continue;
    const key = guidanceCardKey(tip);
    if (!guidance.has(key)) {
      guidance.set(key, { excerpt: tip.excerpt, sourceTitle: tip.guideTitle, sourceUrl: tip.sourceUrl });
    }
  }
  if (!guidance.size && tips.includes('unavailable')) parts.add('Professional guidance is unavailable right now.');
  if (!parts.size && !games.size && !guidance.size && tips.includes('insufficient')) {
    parts.add('I couldn’t find a supported answer in the available guides.');
  }
  const visibleGames = [...games.values()]
    .sort((left, right) => Number(right.showInstructions) - Number(left.showInstructions))
    .slice(0, maxGamesPerReply);
  return { answer: [...parts].join('\n\n'), games: visibleGames, guidance: [...guidance.values()] };
}
