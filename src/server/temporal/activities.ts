import type { ChatState } from '../agent/conversation-state';
import type { TurnInterpretation } from '../agent/interpret-message';
import { findGuidance } from '../rag/guidance-index';
import { findGameIdeas, findGameRules, type CatalogGame, type CatalogRecommendations } from '../services/catalog-service';

export { composeGuidedReply } from '../agent/compose-guided-reply';
export { interpretMessage } from '../agent/interpret-message';

type CatalogAction = Exclude<TurnInterpretation['catalogAction'], 'none'>;

// Load checked recommendations or the documented rules for a particular game.
export async function lookupCatalog(action: CatalogAction, state: ChatState): Promise<CatalogGame[] | CatalogRecommendations> {
  if (action === 'recommend') return findGameIdeas(state.request);

  const activity = await findGameRules(state.request.name, state.shownGames);
  return activity ? [{ activity, fit: null }] : [];
}

// Retrieve relevant guide passages only for turns that ask for professional advice.
export function retrieveGuidance(query: string) {
  return findGuidance(query);
}
