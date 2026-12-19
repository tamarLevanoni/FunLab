import type { ActivityRequest } from '../agent/conversation-state';
import type { CatalogRequest } from '../agent/interpret-message';
import { findGuidance } from '../rag/guidance-index';
import { findGameIdeas, findGameRules, type CatalogResult } from '../services/catalog-service';

export { interpretMessage } from '../agent/interpret-message';

// Load checked recommendations or the documented rules for a particular game.
export async function lookupCatalog(tool: CatalogRequest, request: ActivityRequest): Promise<CatalogResult> {
  if (tool.tool === 'recommendGames') return findGameIdeas(request, tool.guideQuery ?? undefined);

  const activity = await findGameRules(tool.game);
  return { games: activity ? [{ activity }] : [] };
}

// Retrieve relevant guide passages only for turns that ask for professional advice.
export function retrieveGuidance(query: string) {
  return findGuidance(query);
}
