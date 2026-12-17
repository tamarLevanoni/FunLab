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

The server has TODOs for the model, the RAG service, the MCP adapter, and the catalog tools. The placeholder at `POST /api/custom-requests` returns `501` until submission is implemented.

Run `npm run typecheck` and `npm run build` to check the starter. See the [project specification](docs/PROJECT_SPEC.md) for the intended behavior.
