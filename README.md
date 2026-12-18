# FunLab

Run FunLab locally to find screen-free games for a group through an English chat interface.

Use Node.js 26.15.1 or later and set `GOOGLE_GENERATIVE_AI_API_KEY` in `.env.local`. The `.nvmrc` file selects the project's Node.js version with `nvm use`.

```sh
npm ci
npm run dev
```

Open [FunLab on localhost](http://localhost:3000) and send a message. Each tab starts its own conversation. Refreshing the page starts a new conversation, and restarting the server clears the saved state.

## Where to start

`src/ui/Chat.tsx` posts the latest message and the conversation ID, when available. `src/app/api/chat/route.ts` validates the request and passes it to `handleTurn()` in `src/server/agent/funlab-agent.ts`. The agent loads that conversation's state and calls Gemini once to interpret the message. When a turn needs both a game and advice, the agent runs MCP and RAG in parallel and then sends the game results and passages to a second Gemini call with its own instructions.

`src/server/agent/interpret-message.ts` and `src/server/agent/compose-guided-reply.ts` each define their prompt and output schema. `src/server/services/gemini-service.ts` calls Gemini directly through the Vercel AI SDK's Google provider. `src/server/services/catalog-service.ts` calls the three MCP tools, and `src/server/agent/format-answer.ts` presents their results and attributes guidance to its guide.

The catalog MCP client runs inside FunLab. The placeholder at `POST /api/custom-requests` returns `501` until submission is implemented.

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
