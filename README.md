# FunLab

FunLab helps you find screen-free games for a group. To run the chat, choose [Docker Desktop](#run-with-docker-desktop) or [three local terminals](#run-in-three-local-terminals).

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

Build the chat’s development image and leave Compose Watch running. It syncs changes in `src/` to the app container.

```sh
docker compose -f compose.yaml -f compose.dev.yaml build app
docker compose -f compose.yaml -f compose.dev.yaml up --watch
```

After changing Worker code, rebuild and restart its container from a second terminal.

```sh
docker compose up --build --no-deps -d worker
```

### Stop or check Docker

```sh
docker compose down
```

This stops the three FunLab containers and keeps their conversation history. To diagnose `chat_unavailable`, run `docker compose ps` and `docker compose logs temporal worker app` from the FunLab folder. The Worker should report `RUNNING`.

## Run in three local terminals

Run Temporal, the Worker, and Next.js directly on your machine. If Docker Compose is using port `3000`, stop the stack first.

### First-time setup

From the FunLab folder, install the Node.js version in `.nvmrc` and the project dependencies.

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

Keep this terminal open. Saving TypeScript files in `src/server/` or `src/shared/` restarts the Worker automatically. Wait for `RUNNING` before sending a chat message.

### Terminal 3 · Next.js chat

```sh
nvm use
npm run dev
```

Open [FunLab](http://localhost:3000) and try an English message such as “I need a game for 12 eight-year-olds in a classroom for ten minutes. We have no equipment.”

## Watch a conversation in Temporal

After sending a message, open the Workflows list in the `default` namespace for [Docker](http://localhost:8234/namespaces/default/workflows) or [manual mode](http://localhost:8233/namespaces/default/workflows). Open the new `conversationWorkflow` and look at its event history for the `buildTurnReply` Update and the Activities it ran. The Workflow ID is the chat's `conversationId`.

`Running` is normal between messages. Each tab starts its own conversation, and refreshing the page starts a fresh one. An open tab can continue its conversation after a Next.js restart on the same version. In manual mode, `.temporal.sqlite` retains history across Temporal server restarts.

After an incompatible Workflow or Activity change, refresh FunLab to start a new conversation. This applies to both launch methods. [Project compatibility policy](AGENTS.md)

## Stop or troubleshoot the local terminals

- **Stop.** Press `Ctrl+C` in each terminal, leaving the Temporal server until last. The local database stays on disk.
- **`chat_unavailable` (HTTP 503).** Check that the Temporal server is listening on `7233` and the Worker shows `RUNNING`. If both are up, check the Worker terminal and confirm that `.env.local` contains your Gemini key.
- **Professional guidance is unavailable.** Run `nvm use` and then `npm run rag:index` from the FunLab folder to build the full guidance index. Game-only requests can run before you build it.

## Find the code

`src/ui/Chat.tsx` posts the latest message with a `turnId` that it reuses on retries and the conversation ID when available. `src/app/api/chat/route.ts` validates the request and passes it to `handleTurn()` in `src/server/agent/funlab-agent.ts`. The Temporal client uses the first submission's ID to start or find the Workflow and sends each attempt as a `buildTurnReply` Update. Next.js waits for the result.

The Worker runs the Workflow in `src/server/temporal/workflows.ts` and the Activities in `src/server/temporal/activities.ts`. The Workflow calls `resolveTurn()` for each message and saves the updated state after the reply is ready. The turn handler applies the facts and intent from Gemini, runs the requested lookups, and formats one reply. Rules and separate facilitation advice can run in parallel.

`src/server/agent/interpret-message.ts` captures group requirements and preferences. The catalog checks the full set of records against required constraints while looking up guidance that can inform the choice. Rule review keeps up to 20 request candidates and can add up to four based on a guide. Every required objective and guide-based promotion needs a verified rule quote. If no verified game is available, the chat asks one question only when a plausible match depends on a detail the group can confirm. `src/server/services/gemini-service.ts` calls Gemini through the Vercel AI SDK's Google provider.

The catalog MCP client runs inside the Worker. The placeholder at `POST /api/custom-requests` returns `501` until submission is implemented.

## Run checks

Run `npm run typecheck` and `npm run build` to check the app.

- `npm run test:conversation:local` checks a short Hebrew conversation with a simulated model. It needs neither Temporal nor a Gemini key.
- `npm run test:workflow` starts test Workers and uses a dedicated local Temporal server. Use `localhost:7233` or set `TEMPORAL_ADDRESS`.
- `npm run test:conversation` checks live replies. Start FunLab with your Gemini key in `.env.local` and build the full guidance index with `npm run rag:index`. The HTTP test uses `localhost:3000` unless you set `FUNLAB_TEST_URL`.

See the [project specification](docs/PROJECT_SPEC.md) for the expected chat behavior.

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
