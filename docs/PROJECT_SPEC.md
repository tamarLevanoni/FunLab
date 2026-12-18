# FunLab project specification

FunLab helps adults find a screen-free game for children. Use the English chat to describe the group and get up to three games with short instructions, or request a custom activity.

## Runnable chat

The chat sends `{ message, conversationId? }` to `POST /api/chat`. The route validates the request and calls `handleTurn()`, which returns `{ conversationId, answer }`. The page keeps the visible transcript and the conversation ID.

One Next.js application runs the page, the conversation agent, and the internal MCP client. The server creates a random ID on the first turn and keeps each conversation's state in a `Map` keyed by that ID. Refreshing the page starts a new conversation. A server restart clears the map, and a request with an expired ID returns `404` with `conversation_expired`. Custom-request submission remains a separate step and returns `501`.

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
2. **Save the question and wait.** Store the known request details, question text and exact field or condition on the server under the conversation ID. Return the question and finish the HTTP request.
3. **Resume on the next message.** Send the reply with the conversation ID. The agent loads the stored state, applies the answer, merges explicit additions or corrections, and looks for games again. An unrelated reply or a question about the rules can leave the clarification pending.
4. **Future custom requests.** Draft a brief from the known details. On **Send custom request**, save it and return an ID. Retrying the same submission returns the same ID.

## Code and LLM responsibilities

The interface, fixed labels, clarification questions, and fallback messages are in English. Gemini is instructed to write greetings and composed advice in the language of the latest user message. Catalog instructions and quoted guide passages are displayed as written in the source.

- **Interpretation.** One Gemini generation receives the latest message, known group details, pending question and recently shown games. It returns explicit updates, an optional answer to the pending question, a `catalogAction` and an optional `guidanceQuery`. The catalog action and guidance query are independent, so a turn can request both.
- **Tool execution.** Code owns the chat state and validates the interpretation. Game requests follow the fixed MCP search, fit check, and detail sequence. Rules requests read the game record directly. A guidance query invokes RAG and adds an embedding call. MCP and RAG run in parallel when both are requested.
- **Composition.** When a turn has both game results and retrieved passages, a second Gemini call receives the question, games with their fit results, and passages as JSON data. As in Lev-Boots, a separate `systemInstruction` tells the model how to use retrieved evidence. The model selects game IDs and can write a tip citing one supplied passage. The code checks the selected IDs, renders the catalog facts and guide title, and controls any pending question. If composition fails, the catalog reply is still available. [Lev-Boots RAG service](https://github.com/tamarLevanoni/rag-lev-boots-project/blob/main/server/services/ragService.ts#L53)
- **Turn budget.** Catalog turns use one generation. Advice-only turns use one generation and one embedding call and quote a guide passage. A turn with both game results and guidance uses two generations and one embedding call.

## File layout

The starter uses Next.js and TypeScript. The scheduling exercise separates its turn loop, model call and tool handlers in `agent.js`, `llmService.js` and `tools.js`. LLM Fundamentals separates model transport from parsing, and the React state exercise keeps interactive state near its UI. In the target flow, one chat input starts one turn, and the server calls a fixed set of catalog tools.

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
scripts/rag.ts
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
- **`src/app/api/chat/route.ts`** validates `POST /api/chat` and delegates to `handleTurn()`. It returns an answer and ID, `404` for an expired ID, or `409` when a turn is already underway for the same ID.
- **`src/app/api/custom-requests/route.ts`** reserves the separate endpoint for approved drafts.

### Shared HTTP contract and conversation agent

- **`src/shared/chat-api-contract.ts`** defines the chat HTTP request and response shared by the browser and route.
- **`src/server/agent/conversation-state.ts`** defines the group facts, pending questions, and shown games stored on the server.
- **`src/server/agent/funlab-agent.ts`** holds the single `FunLabAgent` and its map of group facts, pending questions, and shown games. The agent commits state after a successful turn and preserves the earlier state when interpretation or catalog lookup fails.
- **`src/server/agent/interpret-message.ts`** holds the interpretation instructions and output schema for classifying the request and applying explicit updates.
- **`src/server/agent/compose-guided-reply.ts`** holds the composition instructions and output schema for selecting games and citing guidance on combined turns.
- **`src/server/agent/format-answer.ts`** formats documented rules, matching and provisional games, and attributed guide excerpts or composed advice for the chat transcript.

### Services, MCP tools, and retrieval

- **`src/server/services/gemini-service.ts`** uses Vercel AI SDK's Google provider to send instructions and data to Gemini 3.5 Flash-Lite. `Output.object()` validates the result using the caller's Zod schema. Each call permits one generation attempt and uses `GOOGLE_GENERATIVE_AI_API_KEY`.
- **`src/server/services/catalog-service.ts`** runs the fixed MCP tool calls and pairs up to three full game records with their fit results.
- **`src/server/mcp/catalog-mcp.ts`** connects FunLab's client and three read-only tools through an in-memory MCP transport. Zod validates the tool input and output. An empty search returns an empty list, a missing ID returns `not_found`, and an unavailable catalog returns a tool error.
- **`src/server/tools/catalog-tools.ts`** reads `data/catalog/activities.json`. `search_activities` matches an optional name and all supplied tags, returning up to 10 summaries by default and at most 20. `check_activity_constraints` takes a game ID and known group constraints, then gives a reason for each supported, conflicting, or unknown condition. It also surfaces documented venue requirements that still need confirmation. `get_activity_details` returns the documented record by ID.
- **`src/server/rag/chunking.ts`** verifies the guide manifest, preserves Markdown heading paths and pairs table cells with their column labels. It keeps CDC tips under their original age headings. **`src/server/rag/guidance-index.ts`** stores one 768-dimensional Gemini embedding per passage and retrieves up to three passages by cosine similarity. **`src/server/rag/embeddings.ts`** uses the Google Gen AI SDK with the same environment key.
- **Custom requests.** A future `saveCustomRequest(draft)` will insert the approved brief into SQLite and return its request ID. A unique draft ID will make a retry return the original record.

### Data, setup and checks

- **`data/catalog/activities.json`** contains the 361 prepared game records with stable IDs and instructions. **`data/catalog/sources/`** holds archived catalog source PDFs. **`data/knowledge/guides/`** contains the Markdown guidance files listed in `data/knowledge/sources.json`.
- **Conversation check.** Interleave two English conversations and check that each retains its own group details and venue confirmation. Check the generation budget in game-only, advice-only, and combined turns. Verify that a composed tip cites a retrieved passage and keeps the game fit result unchanged.
- **`.nvmrc`** selects Node.js 26.15.1. **`package.json`** defines the development, build, and check commands, and **`package-lock.json`** pins dependencies. **`.gitignore`** keeps keys, generated files, and the local SQLite database out of Git. **`README.md`** gives the setup and run commands.

### What happens while the chat waits

`handleTurn()` stores the known request and exact question target in the agent. The browser includes the same ID in the next request. For “Yes, and there are sixteen now,” the model interprets the confirmation and the count. The agent attaches the confirmation to the stored condition, updates the count, clears the question, and checks the catalog again.

## Target demo conversations

**A room requirement and a change in group size.** A teacher asks whether twelve eight-year-olds can play **Four Corners** in a classroom in ten minutes with no equipment. The agent asks about the four identifiable corners. A question about the rules keeps the venue question pending. When the teacher says, “Yes, and four more children have joined us,” the browser sends the message and conversation ID. The agent updates the count to **16** and verifies the fit. The catalog lists ages **6–10**, **5–60 players** and **5–10 minutes**. [Catalog record](../data/catalog/activities.json)

**Several fixed limits and a custom request.** A facilitator writes, “I have twenty three-year-olds in a small classroom for seven minutes. There’s no equipment and everyone needs to stay seated.” The code finds no documented game that meets the stated limits. The chat explains the gap and offers a custom request. If the facilitator adds, “Seven minutes is fixed, but we have a second adult,” keep the time limit and add the new detail to the brief. On **Send custom request**, save the brief and return its ID.

The interactive demo uses the prepared local data and a Gemini key. [Run FunLab](../README.md)
