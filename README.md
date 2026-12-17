# FunLab starter

Run the starter to open the Hebrew or English chat and send a message to the local API. The server returns a demo reply.

Use Node.js 20.9 or later.

```sh
npm ci
npm run dev
```

Open [FunLab on localhost](http://localhost:3000) and send a message. The app runs without credentials or a database.

## Where to start

`src/ui/Chat.tsx` sends `POST /api/chat`. The route validates the input with Zod and calls `handleTurn()` in `src/server/conversation.ts`. That function is the entry point for implementing the chat behavior.

The server has TODOs for chat interpretation, the MCP adapter, and the catalog tools. The placeholder at `POST /api/custom-requests` returns `501` until submission is implemented.

Run `npm run typecheck` and `npm run build` to check the starter. See the [project specification](docs/PROJECT_SPEC.md) for the intended behavior.

## Try guidance retrieval

Set `GEMINI_API_KEY` in `.env.local` to index and search the professional guides from the command line.

```sh
npm run rag:index -- playworks-skill-guide
npm run rag:search -- "What signal should I teach children to start and stop a game?" playworks-skill-guide
```

The search prints up to three passages with guide titles, section IDs, and source lines. Omit the guide ID from both commands to index and search all five guides. Generated indexes stay in `data/knowledge/` on your machine. The chat continues to return its demo reply.
