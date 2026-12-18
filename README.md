# FunLab

Run FunLab locally to find screen-free games for a group through an English chat interface.

Use Node.js 26.15.1 LTS and [Temporal CLI 1.11.0](https://github.com/temporalio/cli/releases/tag/v1.11.0). Set `GOOGLE_GENERATIVE_AI_API_KEY` in `.env.local`. The `.nvmrc` file selects the project's Node.js version with `nvm use`.

```sh
npm ci
npm run rag:index
```

The index is required for professional guidance. Game-only requests can run before you build it.

Start the Temporal server, Worker, and Next.js app in three terminals from the project root.

```sh
temporal server start-dev --db-filename .temporal.sqlite
```

```sh
npm run temporal:worker
```

```sh
npm run dev
```

Open [FunLab on localhost](http://localhost:3000). Each tab starts its own conversation. Refreshing the page starts a new conversation. An open tab can continue its conversation after a Next.js restart once Next.js is back up. The Temporal server stores the conversation history in `.temporal.sqlite`. You can inspect it in the [Temporal UI](http://localhost:8233).

## Where to start

`src/ui/Chat.tsx` posts the latest message and the conversation ID, when available. `src/app/api/chat/route.ts` validates the request and passes it to `handleTurn()` in `src/server/agent/funlab-agent.ts`. The Temporal client starts a Workflow on the first message and sends each turn as a `buildTurnReply` Update. Next.js waits for the result.

The Worker runs the Workflow in `src/server/temporal/workflows.ts` and the Activities in `src/server/temporal/activities.ts`. The Workflow applies the changes extracted by Gemini before searching. When the turn needs both games and professional advice, it runs MCP and RAG in parallel. A second generation runs only if it has at least one game and one guide passage.

`src/server/agent/interpret-message.ts` and `src/server/agent/compose-guided-reply.ts` each define their prompt and output schema. `src/server/services/gemini-service.ts` calls Gemini directly through the Vercel AI SDK's Google provider. `src/server/services/catalog-service.ts` calls the three MCP tools, and `src/server/agent/format-answer.ts` presents their results and attributes guidance to its guide.

The catalog MCP client runs inside the Worker. The placeholder at `POST /api/custom-requests` returns `501` until submission is implemented.

Run `npm run typecheck` and `npm run build` to check the app. [Project specification](docs/PROJECT_SPEC.md)

## Use the catalog from server code

Use `withCatalogClient()` in `src/server/mcp/catalog-mcp.ts`. It connects a client and server in the same process and reads the local activity snapshot without credentials.

Call `search_activities` with `{ "name": "Four Corners" }`, then use the returned ID with `get_activity_details`. Call `check_activity_constraints` with the same ID and known group details. For example, `venueConditions: { "four identifiable corners": true }` records a confirmed room requirement.

## Try guidance retrieval

Set `GOOGLE_GENERATIVE_AI_API_KEY` in `.env.local` to index and search the professional guides from the command line.

```sh
npm run rag:index -- playworks-skill-guide
npm run rag:search -- "What signal should I teach children to start and stop a game?" playworks-skill-guide
```

The search prints up to three passages with guide titles, section IDs, and source lines. Run `npm run rag:index` to build the full index used by the chat. Advice-only turns quote a guide passage. A combined game and advice turn can use the same passages for a composed and attributed tip.
