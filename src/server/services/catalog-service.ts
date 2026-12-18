import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { z } from 'zod';
import type { ActivityRequest, ShownGame } from '../agent/conversation-state';
import { withCatalogClient } from '../mcp/catalog-mcp';
import { checkOutput, detailsOutput, searchOutput, type Activity } from '../tools/catalog-schema';

export type CatalogGame = {
  activity: Activity;
  fit: z.infer<typeof checkOutput> | null;
};

// Call a local MCP tool and validate the structured response before using catalog facts.
async function callCatalogTool<Output extends z.ZodType>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  schema: Output,
): Promise<z.output<Output>> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error('The activity catalog is unavailable.');
  return schema.parse(result.structuredContent);
}

// Find up to three game ideas and keep each full record paired with its MCP fit result.
export async function findGameIdeas({ name, tags, venueConditions, ...constraints }: ActivityRequest): Promise<CatalogGame[]> {
  return withCatalogClient(async (client) => {
    const { activities } = await callCatalogTool(client, 'search_activities', {
      ...(name ? { name } : { tags: tags ?? [] }),
      limit: 20,
    }, searchOutput);

    // Check each candidate with its own venue answers. The checks can run in parallel.
    const checked = await Promise.all(activities.map(({ id }) => callCatalogTool(client, 'check_activity_constraints', {
      activityId: id,
      constraints: { ...constraints, venueConditions: venueConditions?.[id] },
    }, checkOutput)));
    // Prefer verified matches and offer unconfirmed ideas only when no candidate is verified.
    const supported = checked.filter(({ status }) => status === 'supported');
    const selected = (supported.length ? supported : checked.filter(({ status }) => status === 'unknown')).slice(0, 3);
    // Load full instructions only for the shortlist that can be shown.
    const details = await Promise.all(selected.map(async (fit) => {
      const { activity } = await callCatalogTool(client, 'get_activity_details', { activityId: fit.activityId }, detailsOutput);
      return activity ? { activity, fit } : null;
    }));

    return details.filter((record) => record !== null);
  });
}

// Resolve a rules request by its explicit name or the single game already shown.
export async function findGameRules(name: string | null | undefined, shownGames: ShownGame[]): Promise<Activity | null> {
  if (!name && shownGames.length !== 1) return null;

  return withCatalogClient(async (client) => {
    let activityId: string | undefined = shownGames[0]?.id;
    if (name) {
      const { activities } = await callCatalogTool(client, 'search_activities', { name, limit: 2 }, searchOutput);
      // Use the exact match or a unique partial match to avoid opening the wrong game's rules.
      const exact = activities.find((activity) => activity.name.toLowerCase() === name.toLowerCase());
      activityId = exact?.id ?? (activities.length === 1 ? activities[0].id : undefined);
    }
    if (!activityId) return null;

    const { activity } = await callCatalogTool(client, 'get_activity_details', { activityId }, detailsOutput);
    return activity;
  });
}
