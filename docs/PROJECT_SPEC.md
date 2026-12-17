# FunLab project specification

FunLab helps adults find a screen-free game for children. Describe the group in Hebrew or English to get up to three games with short instructions, or request a custom activity.

## Runnable starter

The starter ships a Hebrew and English chat. It sends `{ message, locale }` to `POST /api/chat`. The route validates the request and calls `handleTurn()`, which returns a demo `{ answer }`. The page displays the reply and keeps the visible transcript. Each request sends the latest message and language.

The starter follows the Lev-Boots exercise pattern of a working UI and a placeholder chat service. One Next.js application runs the page and both HTTP routes. Guidance retrieval runs from the command line, and an internal MCP client calls the three catalog tools in the same process. Chat interpretation and storage are exercise TODOs, and the custom-request route returns `501`. [Lev-Boots exercise](https://github.com/JonaCodes/rag-lev-boots-project/blob/main/README.md)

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
2. **Save the question and wait.** Keep the known request details, question text and exact field or condition in the current browser page. Return the question and finish the HTTP request.
3. **Resume on the next message.** Send the reply with the saved details and question. Apply the answer, merge explicit additions or corrections, and look for games again. Clear the question once answered or no longer relevant. An ambiguous or unrelated reply leaves it pending.
4. **Submit a custom request.** Draft a brief from the known details. On **Send custom request**, save it and return an ID. Retrying the same submission returns the same ID.

## Code and LLM responsibilities

- **LLM.** Receives the latest message, known details, the pending question and any recent turns needed for context. Returns intent, explicit updates and wording for the reply or custom brief.
- **Code.** Owns the chat state, checks the model's response shape and decides whether the question is resolved. Reads catalog facts through MCP, checks stated must-haves before showing a match, and presents the game. Saves custom requests and returns their IDs.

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
    contracts.ts
  server/
    conversation.ts
    llm.ts
    rag/
      chunking.ts
      embeddings.ts
      index.ts
    mcp/index.ts
    tools/
      catalog-schema.ts
      index.ts
data/
  catalog/activities.json
  catalog/sources/
  knowledge/sources.json
  knowledge/guides/
scripts/rag.ts
package.json
package-lock.json
next.config.ts
tsconfig.json
.gitignore
README.md
```

### Target page and HTTP routes

- **`src/app/layout.tsx`** defines the shared page shell. **`src/app/page.tsx`** mounts `Chat`, which owns the language selection.
- **`src/ui/Chat.tsx`** renders messages, game cards, one open question and the custom request brief. `sendMessage(text)` sends the current chat state with the new message, then stores the returned state. `submitCustomRequest(draft)` sends the displayed brief and shows the returned ID. The UI holds the state in the open page and prevents overlapping submissions.
- **`src/app/api/chat/route.ts`** exposes `POST /api/chat`. `POST()` reads the incoming request, calls `handleTurn()` and returns its response. A clarification is a normal response that completes this HTTP request.
- **`src/app/api/custom-requests/route.ts`** exposes `POST /api/custom-requests`. `POST()` reads the draft ID and brief, calls `saveCustomRequest()` and returns the saved request ID.

### Target shared data and turn handling

- **`src/shared/contracts.ts`** defines the shapes shared across the browser and server. `ActivityRequest` holds the known group, goal and limits. `PendingQuestion` stores the exact question and the field or venue condition it refers to. `ChatState` holds the request, one pending question, recent turns and shown game IDs. `TurnInput` adds the latest message and language. `TurnResult` returns the updated state plus game cards, a question, a custom brief or an explanation. `CustomDraft` carries a stable draft ID and the brief. Keep HTTP schemas here and infer their input types from Zod. Keep the model's `Interpretation` schema with the model integration.
- **`src/server/conversation.ts`** owns the turn. `handleTurn(input)` calls `interpretMessage()`, applies the result, calls the catalog when needed and builds `TurnResult`. `applyReply(state, interpretation)` merges explicit updates and applies a short answer to the specific pending question. It preserves unresolved questions when a reply is ambiguous or asks for an explanation. `chooseReply(state, intent, candidates)` chooses up to three games, a question that can affect the choice, or a short explanation of the limiting constraint. `createCustomDraft(request, wording)` prepares a brief with a stable ID for the separate submission route.
- **`src/server/llm.ts`** holds the prompt and provider call. `interpretMessage({ message, locale, request, pendingQuestion, recentTurns })` sends the message, the known details and the exact question when present. Include recent turns when the message refers back to them. Return `intent`, `updates`, an optional `answer` about the pending question and short `wording`. A malformed response produces a retry message and preserves the saved request. The local demo can use a stub with the same input and output.

### Catalog tools, guidance and storage

- **`src/server/tools/`** reads `data/catalog/activities.json`. `search_activities` matches an optional name and all supplied tags, returning up to 10 summaries by default and at most 20. `check_activity_constraints` takes a game ID and known group constraints, then gives a reason for each supported, conflicting, or unknown condition. It also surfaces documented venue requirements that still need confirmation. `get_activity_details` returns the documented record by ID.
- **`src/server/mcp/`** connects FunLab's client and three read-only tools through an in-memory MCP transport. Zod validates the tool input and output. An empty search returns an empty list, a missing ID returns `not_found`, and an unavailable catalog returns a tool error. The target conversation will use `withCatalogClient()` to search, check candidates, and fetch details for selected games.
- **`src/server/rag/`** verifies the guide manifest, preserves Markdown heading paths and pairs table cells with their column labels. It keeps CDC tips under their original age headings. The index stores one 768-dimensional Gemini embedding per passage and reuses embeddings when the text is unchanged. `findGuidance(query)` returns up to three passages by cosine similarity, with their source IDs and line numbers. The future chat can cite those passages and add a game card when the catalog checks support a match.
- **Custom requests.** A future `saveCustomRequest(draft)` will insert the approved brief into SQLite and return its request ID. A unique draft ID makes a retry return the original record. The browser carries the active conversation and its pending question.

### Data, setup and checks

- **`data/catalog/activities.json`** contains the 361 prepared game records with stable IDs and instructions. **`data/catalog/sources/`** holds archived catalog source PDFs. **`data/knowledge/guides/`** contains the Markdown guidance files listed in `data/knowledge/sources.json`.
- **Starter check.** Send a message in the browser and confirm that the reply came from `POST /api/chat`. For the target app, exercise a clarification that stays open, a reply that resolves it while correcting another detail, and a repeated custom submission.
- **`package.json`** defines the development, build and check commands. **`package-lock.json`** pins dependencies. **`tsconfig.json`** sets the TypeScript project options. **`.gitignore`** keeps keys, generated files and the local SQLite database out of Git. **`README.md`** gives the starter setup and run commands.

### What happens while the chat waits

`handleTurn()` returns the question together with the known request and its target. `Chat.tsx` displays the question, stores the returned state and waits for the next message. The next `sendMessage()` includes that state. For a reply like “Yes, and there are sixteen now,” the LLM interprets both the answer and the count. `applyReply()` attaches “yes” to the stored condition, updates the count, clears the question and hands the updated request back to the catalog lookup.

## Target demo conversations

**A room requirement and a change in group size.** A teacher writes, “I have twelve eight-year-olds in a classroom, ten minutes of play time and no equipment. What can we play?” The code finds **Four Corners** and asks, “Can the children use four distinct corners of the room?” If the teacher asks how the game works, show the rules and keep the question pending. When they say, “Yes, and four more children have joined us,” send the known request and pending question with the new message. The LLM interprets the answer and updates the count to **16**. The code keeps the other details and recommends Four Corners with its rules. The catalog lists ages **6–10**, **5–60 players** and **5–10 minutes**. [Catalog record](../data/catalog/activities.json)

**Several fixed limits and a custom request.** A facilitator writes, “I have twenty three-year-olds in a small classroom for seven minutes. There’s no equipment and everyone needs to stay seated.” The code finds no documented game that meets the stated limits. The chat explains the gap and offers a custom request. If the facilitator adds, “Seven minutes is fixed, but we have a second adult,” keep the time limit and add the new detail to the brief. On **Send custom request**, save the brief and return its ID.

The target demo uses the prepared local data and a credential-free mode. Run the current starter using the [README](../README.md).
