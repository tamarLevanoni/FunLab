import type { ChatState } from '../agent/conversation-state';
import type { TurnInterpretation } from '../agent/interpret-message';
import type { Passage } from '../rag/chunking';
import { findGuidance } from '../rag/guidance-index';
import { findGameIdeas, findGameRules, type CatalogGame } from '../services/catalog-service';

export { composeGuidedReply } from '../agent/compose-guided-reply';
export { interpretMessage } from '../agent/interpret-message';

type CatalogAction = Exclude<TurnInterpretation['catalogAction'], 'none'>;

// Load checked recommendations or the documented rules for a particular game.
export async function lookupCatalog(action: CatalogAction, state: ChatState): Promise<CatalogGame[]> {
  if (action === 'recommend') return findGameIdeas(state.request);

  const activity = await findGameRules(state.request.name, state.shownGames);
  return activity ? [{ activity, fit: null }] : [];
}

// Retrieve relevant guide passages only for turns that ask for professional advice.
export function retrieveGuidance(query: string): Promise<Passage[]> {
  return findGuidance(query);
}
