# FunLab project specification

FunLab helps adults find a screen-free game for children. Use the English chat to describe the group and get up to three games with short instructions, or request a custom activity.

## Runnable chat

The chat sends `{ message, conversationId? }` to `POST /api/chat`. The route validates the request and calls `handleTurn()`, which returns `{ conversationId, answer }`. The page keeps the visible transcript and the conversation ID.

Next.js starts one Temporal `conversationWorkflow` on the first message, using a generated UUID as both the conversation ID and the Workflow ID. Every message is a `buildTurnReply` Update, and Next.js waits for its result. Follow-up messages use the existing Workflow. A missing conversation returns `404` with `conversation_expired`, a concurrent turn returns `409` with `conversation_busy`, and an unavailable chat returns `503` with `chat_unavailable`.

The local Worker runs the Workflow and its Activities, including the internal MCP client. The Workflow holds the group details, pending question, and recently shown games. An open tab can continue its conversation after a Next.js restart while Temporal retains the Workflow. Refreshing the page starts a new conversation. Custom-request submission remains a separate step and returns `501`.

## Data

Use the 361 documented games in `data/catalog/activities.json` through the read-only MCP catalog.

```ts
type Range<T> = {
  min: T | null;
  max: T | null;
};

type Activity = {
  id: string;
  name: string;
  instructions: string;
  tags: string[];
  recommendedAge: Range<number> | null;
  recommendedGrades: Range<string> | null;
  participantCount: Range<number> | null;
  durationMinutes: Range<number> | null;
  materials: string[] | null;
  environments: string[] | null;
  constraints: string[] | null;
};

type Catalog = Activity[];
```

Keep each `id` stable. Use `name` and `instructions` on game cards and `tags` for activity types and play mechanics in search. Use the ranges, `materials`, `environments` and `constraints` to check fit. Age is in years, duration is in minutes and grades retain their source labels, such as `Pre-K`, `K` and `3`. Keep a grade recommendation in `recommendedGrades` and use `recommendedAge` for a documented age recommendation.

`null` marks an undocumented field or range bound. `materials: []` means the documented version requires no equipment. Venue tags describe the setting and `constraints` hold documented conditions, such as four identifiable corners. Evaluate access needs against documented requirements and report unknown fit when the record lacks evidence.

Name the guide when using professional guidance to explain an adaptation.

## Chat conversation

1. **Start with what the user gave.** Show game ideas even from a short request. Label unconfirmed details and ask one question if the answer changes what the group can play.
2. **Save the question and wait.** The Workflow stores the known request details, question text, and exact field or condition when the reply is ready. The Update returns the question and Next.js finishes the HTTP request.
3. **Resume on the next message.** Send the reply with the conversation ID. The Workflow applies the answer and merges explicit additions or corrections into a copy of the stored state before it searches. An unrelated reply or a question about the rules can leave the clarification pending.
4. **Future custom requests.** Draft a brief from the known details. On **Send custom request**, save it and return an ID. Retrying the same submission returns the same ID.

## Code and LLM responsibilities

The interface, fixed labels, clarification questions, fallback messages, and guidance recommendations are in English. Gemini is instructed to write greetings in the language of the latest user message. The app displays catalog instructions as written in the source.

- **Interpretation.** Gemini receives the latest message and saved conversation state. It marks game goals and group constraints as required or preferred. Code cross-checks clear statements of age, group size, time and equipment. The catalog action and guidance query are independent.
- **Tool execution.** For recommendations, the MCP catalog checks required group constraints across the catalog before ranking. The service checks goal evidence in the rules of up to 20 likely confirmed candidates, rejects any missing required goal, and ranks by preferences. If no confirmed game passes, it can review up to 20 candidates whose remaining fit checks the user can answer. It asks one question about a game that also passes the required goal check. Rules requests resolve a documented game by name or ID. RAG and the catalog run in parallel when both are requested.
- **Composition.** With at least one game and one supporting guide passage, a separate Gemini call receives the question, games with their fit results, and passages as JSON data. As in Lev-Boots, separate instructions tell the model how to use retrieved evidence. The model selects game IDs and can write a short tip based on one supplied passage. The Workflow checks those game and passage IDs, renders the catalog facts and the tip, and controls any pending question. If composition fails, the catalog reply is still available. [Lev-Boots RAG service](https://github.com/tamarLevanoni/rag-lev-boots-project/blob/main/server/services/ragService.ts#L53)
- **Turn budget.** Each Activity gets one attempt in Temporal and each text generation has zero Vercel AI SDK retries. Interpretation can make one fresh call when Gemini returns an invalid structured response. Catalog recommendations use one goal review for confirmed candidates and a second only if a viable question is needed. Advice-only turns normally use two text calls and a query embedding. They show a verified recommendation of at most 45 words or say the guides could not support an answer. Each Activity has 30 seconds from scheduling through execution, including time waiting for the Worker. Next.js waits up to 120 seconds for the Update.

## File layout

The project uses Next.js and TypeScript. The scheduling exercise separates its turn loop, model call and tool handlers in `agent.js`, `llmService.js` and `tools.js`. LLM Fundamentals separates model transport from parsing, and the React state exercise keeps interactive state near its UI. Each chat input starts a turn in its conversation Workflow, which calls a fixed set of Activities.

```text
src/
  app/
    globals.css
    layout.tsx
    page.tsx
    api/
      chat/route.ts
      custom-requests/route.ts
  ui/
    Chat.tsx
  shared/
    chat-api-contract.ts
  server/
    agent/
      compose-guided-reply.ts
      conversation-state.ts
      funlab-agent.ts
      format-answer.ts
      interpret-message.ts
    temporal/
      activities.ts
      client.ts
      turn-contract.ts
      workflows.ts
    services/
      catalog-service.ts
      gemini-service.ts
    rag/
      chunking.ts
      embeddings.ts
      guidance-index.ts
    mcp/catalog-mcp.ts
    tools/
      catalog-schema.ts
      catalog-tools.ts
data/
  catalog/activities.json
  catalog/sources/
  knowledge/sources.json
  knowledge/guides/
scripts/
  rag.ts
  temporal-worker.ts
package.json
package-lock.json
.nvmrc
next.config.ts
tsconfig.json
.gitignore
README.md
```

### Page and HTTP routes

- **`src/app/layout.tsx`** sets the page's English language and left-to-right direction. **`src/app/page.tsx`** mounts `Chat`.
- **`src/ui/Chat.tsx`** renders the transcript and sends each message with the stored conversation ID. The UI prevents overlapping submissions and resets an expired conversation.
- **`src/app/api/chat/route.ts`** validates `POST /api/chat` and delegates to `handleTurn()`. It returns an answer and ID on success, `400` for invalid input, `404` for an expired ID, `409` for an overlapping turn, and `503` when the chat is unavailable.
- **`src/app/api/custom-requests/route.ts`** reserves the separate endpoint for approved drafts.

### Shared HTTP contract and conversation agent

- **`src/shared/chat-api-contract.ts`** defines the chat HTTP request and response shared by the browser and route.
- **`src/server/agent/conversation-state.ts`** defines the group facts, pending questions, and shown games stored in the Workflow.
- **`src/server/agent/funlab-agent.ts`** starts the first turn with a new conversation ID or sends a follow-up with the existing ID. It translates the Temporal result into an outcome for the HTTP route.
- **`src/server/agent/interpret-message.ts`** holds the interpretation instructions and output schema for classifying the request and applying explicit updates.
- **`src/server/agent/compose-guided-reply.ts`** holds the composition instructions and output schema for selecting games and citing guidance on combined turns.
- **`src/server/agent/format-answer.ts`** formats documented rules, matching and provisional games, and attributed guide excerpts or composed advice for the chat transcript.

### Temporal Workflow and Worker

- **`src/server/temporal/client.ts`** connects Next.js to Temporal. It starts a Workflow with the first Update and sends follow-up Updates to the existing Workflow.
- **`src/server/temporal/turn-contract.ts`** defines the identifiers and Update result shared by Next.js and the Worker.
- **`src/server/temporal/workflows.ts`** registers `buildTurnReply`, permits one turn at a time per conversation, and sequences the Activities. It commits state after the reply is ready. A failed interpretation or catalog lookup preserves the earlier state.
- **`src/server/temporal/activities.ts`** exposes `interpretMessage`, `lookupCatalog`, `retrieveGuidance`, and `composeGuidedReply` to the Workflow. The Activities call the existing Gemini, MCP, and RAG services.
- **`scripts/temporal-worker.ts`** runs the Workflow and Activities in a local process launched with `npm run temporal:worker`.

### Services, MCP tools, and retrieval

- **`src/server/services/gemini-service.ts`** uses Vercel AI SDK's Google provider to send instructions and data to Gemini 3.5 Flash-Lite. `Output.object()` validates the result using the caller's Zod schema. Each call permits one generation attempt and uses `GOOGLE_GENERATIVE_AI_API_KEY`.
- **`src/server/services/catalog-service.ts`** verifies goal evidence in catalog rules and returns up to three games or one clarification that can advance the search.
- **`src/server/mcp/catalog-mcp.ts`** connects FunLab's client and read-only tools through an in-memory MCP transport. `find_activity_candidates` checks group constraints before limiting candidates. Zod validates tool inputs and outputs.
- **`src/server/tools/catalog-tools.ts`** reads `data/catalog/activities.json`. `search_activities` matches an optional name and all supplied tags, returning up to 10 summaries by default and at most 20. `check_activity_constraints` takes a game ID and known group constraints, then gives a reason for each supported, conflicting, or unknown condition. It also surfaces documented venue requirements that still need confirmation. `get_activity_details` returns the documented record by ID.
- **`src/server/rag/chunking.ts`** verifies the guide manifest, preserves Markdown heading paths and pairs table cells with their column labels. It keeps CDC tips under their original age headings. **`src/server/rag/guidance-index.ts`** stores one 768-dimensional Gemini embedding per passage and retrieves up to three passages by cosine similarity. **`src/server/rag/embeddings.ts`** uses the Google Gen AI SDK with the same environment key.
- **Custom requests.** A future `saveCustomRequest(draft)` will insert the approved brief into SQLite and return its request ID. A unique draft ID will make a retry return the original record.

### Data, setup and checks

- **`data/catalog/activities.json`** contains the 361 prepared game records with stable IDs and instructions. **`data/catalog/sources/`** holds archived catalog source PDFs. **`data/knowledge/guides/`** contains the Markdown guidance files listed in `data/knowledge/sources.json`.
- **Conversation checks.** Run the scenarios in English after code review and approval. Interleave two conversations with different group details and verify that each retains its own details and venue confirmation. Check that a correction from 12 to 16 participants reaches the same turn's catalog Activity. Check the generation budget in game-only, advice-only, and combined turns. Verify that a composed tip cites a retrieved passage and keeps the game fit result unchanged.
- **`.nvmrc`** selects Node.js 26.15.1 LTS. **`package.json`** declares Temporal TypeScript SDK 1.28.0 and defines the development, Worker, build, and check commands. **`package-lock.json`** pins dependencies. **`.gitignore`** keeps keys, generated files, and the local Temporal SQLite database out of Git. **`README.md`** gives the setup and run commands.

### What happens while the chat waits

The Workflow stores the known request and exact question target, then waits for the next Update. The browser includes the same ID in the next request. For “Yes, and there are sixteen now,” the model interprets the confirmation and the count. The Workflow attaches the confirmation to the stored condition, updates the count, clears the question, and checks the catalog with the updated state before returning the reply.

## Target demo conversations

**A room requirement and a change in group size.** A teacher asks whether twelve eight-year-olds can play **Four Corners** in a classroom in ten minutes with no equipment. The agent asks about the four identifiable corners. A question about the rules keeps the venue question pending. When the teacher says, “Yes, and four more children have joined us,” the browser sends the message and conversation ID. The agent updates the count to **16** and verifies the fit. The catalog lists ages **6–10**, **5–60 players** and **5–10 minutes**. [Catalog record](../data/catalog/activities.json)

**Several fixed limits and a custom request.** A facilitator writes, “I have twenty three-year-olds in a small classroom for seven minutes. There’s no equipment and everyone needs to stay seated.” The code finds no documented game that meets the stated limits. The chat explains the gap and offers a custom request. If the facilitator adds, “Seven minutes is fixed, but we have a second adult,” keep the time limit and add the new detail to the brief. On **Send custom request**, save the brief and return its ID.

The interactive demo uses the prepared local data and a Gemini key. [Run FunLab](../README.md)
