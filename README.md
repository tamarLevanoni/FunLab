# FunLab

FunLab helps you find screen-free games for a group. Docker Compose starts the chat, the FunLab Worker, and its Temporal server together.

## Run with Docker Desktop

Open Docker Desktop. In the FunLab folder, create or open `.env.local` and set `GOOGLE_GENERATIVE_AI_API_KEY` to your Gemini key. Then run this from the same folder. The first build can take a few minutes.

```sh
docker compose up --build -d --wait
```

Open [FunLab](http://localhost:3000) for the chat and [Temporal Workflows](http://localhost:8234/namespaces/default/workflows) to see its conversations. The Compose project is named `funlab-chat`. It runs its own Temporal server with a separate history volume and publishes its Web UI on port `8234` so you can keep another Temporal setup on the default port `8233`.

To enable professional guidance, build the index once from the FunLab folder. The generated index is shared with the Worker and stays on disk. Rebuild it after changing a guide. Game-only chat works before this setup.

```sh
docker compose run --rm --no-deps worker npm run rag:index
```

### Develop the chat in Docker

Build the development image for the chat, then leave Watch running in a terminal. Saving files in `src/` updates the chat at [localhost:3000](http://localhost:3000).

```sh
docker compose -f compose.yaml -f compose.dev.yaml build app
docker compose -f compose.yaml -f compose.dev.yaml up --watch
```

After changing the Worker, rebuild it explicitly from another terminal. Open a fresh chat after an incompatible Workflow or Activity change.

```sh
docker compose up --build --no-deps -d worker
```

### Stop or check Docker

```sh
docker compose down
```

This stops the three FunLab containers and keeps their conversation history. To diagnose `chat_unavailable`, run `docker compose ps` and `docker compose logs temporal worker app` from the FunLab folder. The Worker should report `RUNNING`.

## Run in three local terminals

Use this option when you want to run Next.js directly on your machine. Free port `3000` by stopping the Compose stack first.

### First-time setup

From the FunLab folder, install the project's Node.js version and dependencies. The `.nvmrc` file selects Node.js 26.15.1 LTS.

```sh
nvm install
nvm use
npm ci
```

On macOS with Homebrew, run `brew install temporal` if the `temporal` command is missing. The project was verified with [Temporal CLI 1.11.0](https://github.com/temporalio/cli/releases/tag/v1.11.0), where you can also download it directly.

Create or open `.env.local` in the FunLab folder and set `GOOGLE_GENERATIVE_AI_API_KEY` to your Gemini key. Keep that file local.

Open three terminals in the FunLab folder. Run the commands in order and leave each terminal open.

### Terminal 1 · Temporal server

```sh
temporal server start-dev --db-filename .temporal.sqlite
```

Wait for `Temporal Server: localhost:7233`. This process stores conversations in `.temporal.sqlite` and serves the [Temporal UI](http://localhost:8233).

### Terminal 2 · FunLab Worker

```sh
nvm use
npm run temporal:worker
```

Wait for the Worker state to reach `RUNNING`. The Worker processes chat turns through Gemini, the game catalog, and the guidance index.

### Terminal 3 · Next.js chat

```sh
nvm use
npm run dev
```

Open [FunLab](http://localhost:3000) and try an English message such as “I need a game for 12 eight-year-olds in a classroom for ten minutes. We have no equipment.”

## Watch a conversation in Temporal

After sending a message, open the Workflows list in the `default` namespace for [Docker](http://localhost:8234/namespaces/default/workflows) or [manual mode](http://localhost:8233/namespaces/default/workflows). Open the new `conversationWorkflow` and look at its event history for the `buildTurnReply` Update and the Activities it ran. The Workflow ID is the chat's `conversationId`.

`Running` is normal between messages. Each tab starts its own conversation, and refreshing the page starts a fresh one. An open tab can continue its conversation after a Next.js restart on the same version. In manual mode, `.temporal.sqlite` retains history across Temporal server restarts.

After an incompatible Workflow or Activity change, refresh the chat to start a fresh conversation. [Project compatibility policy](AGENTS.md)

## Stop or troubleshoot the local terminals

- **Stop.** Press `Ctrl+C` in each terminal, leaving the Temporal server until last. The local database stays on disk.
- **`chat_unavailable` (HTTP 503).** Check that the Temporal server is listening on `7233` and the Worker shows `RUNNING`. If both are up, check the Worker terminal and confirm that `.env.local` contains your Gemini key.
- **Professional guidance is unavailable.** Run `nvm use` and then `npm run rag:index` from the FunLab folder to build the full guidance index. Game-only requests can run before you build it.

## Find the code

`src/ui/Chat.tsx` posts the latest message with a `turnId` that it reuses on retries and the conversation ID when available. `src/app/api/chat/route.ts` validates the request and passes it to `handleTurn()` in `src/server/agent/funlab-agent.ts`. The Temporal client uses the first submission's ID to start or find the Workflow and sends each attempt as a `buildTurnReply` Update. Next.js waits for the result.

The Worker runs the Workflow in `src/server/temporal/workflows.ts` and the Activities in `src/server/temporal/activities.ts`. The Workflow calls `resolveTurn()` for each message and saves the updated state after the reply is ready. The turn handler applies the facts and intent from Gemini, runs the requested lookups, and formats one reply. Rules and separate facilitation advice can run in parallel.

`src/server/agent/interpret-message.ts` captures group requirements and preferences. The catalog checks the full set of records against required constraints while looking up guidance that can inform the choice. Rule review keeps up to 20 request candidates and can add up to four based on a guide. Every required objective and guide-based promotion needs a verified rule quote. If no verified game is available, the chat asks one question only when a plausible match depends on a detail the group can confirm. `src/server/services/gemini-service.ts` calls Gemini through the Vercel AI SDK's Google provider.

The catalog MCP client runs inside the Worker. The placeholder at `POST /api/custom-requests` returns `501` until submission is implemented.

Run `npm run typecheck` and `npm run build` to check the app. Run `npm run test:workflow` against a dedicated local Temporal server (`localhost:7233` by default, or set `TEMPORAL_ADDRESS`). The suite starts its own Workers and needs no Gemini key. Run `npm run test:conversation` with FunLab running, a full guidance index, and your Gemini key in `.env.local`. It covers short requests, a combined rules and guidance request, and follow-ups that confirm a venue or withdraw a group detail. The live HTTP test uses `http://localhost:3000` by default (override with `FUNLAB_TEST_URL`). [Project specification](docs/PROJECT_SPEC.md)

## Use the catalog from server code

Use `withCatalogClient()` in `src/server/mcp/catalog-mcp.ts`. It connects a client and server in the same process and reads the local activity snapshot without credentials.

Call `get_activity_details` with `{ "name": "Four Corners" }` or `{ "activityId": "playworks-four-corners" }`. Use `search_activities` to browse by title or tags. Call `check_activity_constraints` with the ID and known group details to see individual checks. For example, `venueConditions: { "four identifiable corners": true }` records a confirmed room requirement. Run `npm run test:catalog` for the MCP and shortlist checks.

## Inspect guidance retrieval

Use the same Gemini key to index and search a single guide from a terminal. The full index used by the chat is built separately with `npm run rag:index`.

```sh
npm run rag:index -- playworks-skill-guide
npm run rag:search -- "What signal should I teach children to start and stop a game?" playworks-skill-guide
```

The search checks the six closest passages for evidence that answers the question. It prints up to three supporting passages with a verified excerpt, guide title, section ID, and source lines for each. The chat displays verified guide excerpts with their guide names. Run `npm run test:ranking` with the full index and Gemini key to check that guide evidence can change the ranking while required group limits still apply.
