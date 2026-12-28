# FunLab

FunLab helps you find documented, screen-free games for a group. Put your Gemini key in `.env.local` as `GOOGLE_GENERATIVE_AI_API_KEY`, then choose one way to run the chat.

## Run with Docker Desktop

Open Docker Desktop and run this from the FunLab folder.

```sh
docker compose up --build -d --wait
```

Open [FunLab](http://localhost:3000) for chat and [Temporal Workflows](http://localhost:8234/namespaces/default/workflows) for conversation history.

To enable professional guidance, build the index. Rebuild it after changing a guide.

```sh
docker compose run --rm --no-deps worker npm run rag:index
```

### Develop the chat in Docker

Compose Watch syncs changes in `src/` to the app container.

```sh
docker compose -f compose.yaml -f compose.dev.yaml build app
docker compose -f compose.yaml -f compose.dev.yaml up --watch
```

After changing Worker code, rebuild and restart its container from a second terminal.

```sh
docker compose up --build --no-deps -d worker
```

Run `docker compose down` to stop the stack and keep its history. For `chat_unavailable`, check `docker compose ps` and `docker compose logs temporal worker app`.

## Run in three local terminals

Stop the Docker stack first if it is using port `3000`.

### First-time setup

From the FunLab folder, install Node.js and the project dependencies.

```sh
nvm install
nvm use
npm ci
```

Install the [Temporal CLI](https://github.com/temporalio/cli/releases/tag/v1.11.0) if needed. On macOS, run `brew install temporal`. Run each step below in its own terminal from the FunLab folder.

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

Wait for `RUNNING`. Changes in `src/server/` or `src/shared/` restart the Worker.

### Terminal 3 · Next.js chat

```sh
nvm use
npm run dev
```

Open [FunLab](http://localhost:3000). To enable professional guidance locally, run `npm run rag:index` with the project's Node.js version.

## Watch a conversation in Temporal

In the Temporal UI, open `conversationWorkflow` in the `default` namespace. Its ID matches the chat's `conversationId`. Open a `buildTurnReply` Update to see the Activities it ran. `Running` is normal between messages.

Refresh FunLab after an incompatible Workflow or Activity change to start a new conversation. [Project compatibility policy](AGENTS.md)

## Stop or troubleshoot the local terminals

- **Stop.** Press `Ctrl+C` in each terminal, leaving Temporal until last. `.temporal.sqlite` keeps the history.
- **`chat_unavailable` (HTTP 503).** Check that Temporal is listening on `7233`, the Worker shows `RUNNING`, and `.env.local` contains your Gemini key.
- **Guidance unavailable.** Run `npm run rag:index`. Game searches work before you build the index.

## Run checks

Run `npm run typecheck` and `npm run build` to check the app.

- `npm run test:conversation:local` checks recommendations, rules, follow-ups, and replies when guidance is missing.
- `npm run test:catalog` checks group requirements and verifies guidance excerpts against the index.
- `npm run test:workflow` checks that retrying a chat submission applies its update once. It uses a unique task queue on the Temporal server at `localhost:7233` or `TEMPORAL_ADDRESS`.

See the [project specification](docs/PROJECT_SPEC.md) for the expected chat behavior.

## Inspect guidance retrieval

Use the same Gemini key to index and search a single guide from a terminal. The full index used by the chat is built separately with `npm run rag:index`.

```sh
npm run rag:index -- playworks-skill-guide
npm run rag:search -- "What signal should I teach children to start and stop a game?" playworks-skill-guide
```

The search checks the six closest passages and prints up to three verified excerpts with their sources.
