import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { checkActivityConstraints, findActivityCandidates, getActivityDetails, loadCatalog, searchActivities } from '../tools/catalog-tools';
import { candidateInput, candidateOutput, checkInput, checkOutput, detailsInput, detailsOutput, searchInput, searchOutput } from '../tools/catalog-schema';

const annotations = { readOnlyHint: true, openWorldHint: false };

// Return structured data and a text representation for clients that render text.
function toolResult(data: Record<string, unknown>): CallToolResult {
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
}

// Register the read-only catalog tools for FunLab's internal client.
function createCatalogServer(): McpServer {
  const server = new McpServer({ name: 'funlab-catalog', version: '0.1.0' });
  // Cache the read promise so parallel tool calls share the same validated catalog.
  let catalog: ReturnType<typeof loadCatalog> | undefined;

  // Share the validated catalog within this server and allow a reload after a failed read.
  function readCatalog() {
    catalog ??= loadCatalog().catch((cause: unknown) => {
      catalog = undefined;
      throw new Error('The activity catalog is unavailable.', { cause });
    });
    return catalog;
  }

  server.registerTool(
    'search_activities',
    {
      description: 'Find candidate games by name or catalog tags. Returns a shortlist of IDs, names, and tags.',
      inputSchema: searchInput,
      outputSchema: searchOutput,
      annotations,
    },
    // Search the verified catalog using the client's filters.
    async (input) => toolResult(searchActivities(await readCatalog(), input)),
  );

  server.registerTool(
    'find_activity_candidates',
    {
      description: 'Scan the catalog for games that meet required group constraints or need one decisive confirmation.',
      inputSchema: candidateInput,
      outputSchema: candidateOutput,
      annotations,
    },
    async (input) => toolResult(findActivityCandidates(await readCatalog(), input)),
  );

  server.registerTool(
    'check_activity_constraints',
    {
      description: 'Check one game against known group limits and identify venue conditions that need confirmation.',
      inputSchema: checkInput,
      outputSchema: checkOutput,
      annotations,
    },
    // Verify the candidate against the documented facts and the group's inputs.
    async (input) => toolResult(checkActivityConstraints(await readCatalog(), input)),
  );

  server.registerTool(
    'get_activity_details',
    {
      description: 'Look up a stable game ID for its documented instructions, equipment, ranges, and conditions.',
      inputSchema: detailsInput,
      outputSchema: detailsOutput,
      annotations,
    },
    // Return the documented record for the exact activity ID.
    async ({ activityId }) => toolResult(getActivityDetails(await readCatalog(), activityId)),
  );

  return server;
}

// Run FunLab's catalog calls over MCP entirely within the current process.
export async function withCatalogClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const server = createCatalogServer();
  const client = new Client({ name: 'funlab', version: '0.1.0' });
  // Keep MCP traffic in memory so the tools need no public HTTP endpoint.
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}
