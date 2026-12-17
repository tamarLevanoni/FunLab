# FunLab project specification

FunLab helps adults find a screen-free game for children. Describe the group in Hebrew or English to get up to three games with short instructions, or request a custom activity.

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

This is the target structure for a small Next.js and TypeScript app. Use the homework exercises as models for specific boundaries. The scheduling exercise separates its turn loop, model call and tool handlers in `agent.js`, `llmService.js` and `tools.js`. LLM Fundamentals separates model transport from parsing, and the React state exercise keeps interactive state near its UI. Here, one chat input starts one turn, and the server calls a fixed set of catalog tools.

```text
src/
  app/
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
    catalog.ts
    catalog-mcp.ts
    guidance.ts
    custom-requests.ts
data/
  catalog/activities.json
  catalog/sources/
  knowledge/sources.json
  knowledge/guides/
tests/
  conversation.test.ts
package.json
package-lock.json
tsconfig.json
.env.example
.gitignore
README.md
```

### Page and HTTP routes

- **`src/app/layout.tsx`** defines the shared page shell. **`src/app/page.tsx`** mounts `Chat` with the selected language.
- **`src/ui/Chat.tsx`** renders messages, game cards, one open question and the custom request brief. `sendMessage(text)` sends the current chat state with the new message, then stores the returned state. `submitCustomRequest(draft)` sends the displayed brief and shows the returned ID. The UI holds the state in the open page and prevents overlapping submissions.
- **`src/app/api/chat/route.ts`** exposes `POST /api/chat`. `POST()` reads the incoming request, calls `handleTurn()` and returns its response. A clarification is a normal response that completes this HTTP request.
- **`src/app/api/custom-requests/route.ts`** exposes `POST /api/custom-requests`. `POST()` reads the draft ID and brief, calls `saveCustomRequest()` and returns the saved request ID.

### Shared data and one chat turn

- **`src/shared/contracts.ts`** defines the shapes shared across the browser and server. `ActivityRequest` holds the known group, goal and limits. `PendingQuestion` stores the exact question and the field or venue condition it refers to. `ChatState` holds the request, one pending question, recent turns and shown game IDs. `TurnInput` adds the latest message and language. `TurnResult` returns the updated state plus game cards, a question, a custom brief or an explanation. `CustomDraft` carries a stable draft ID and the brief. Keep runtime schemas for the HTTP inputs and the model's `Interpretation` here.
- **`src/server/conversation.ts`** owns the turn. `handleTurn(input)` calls `interpretMessage()`, applies the result, calls the catalog when needed and builds `TurnResult`. `applyReply(state, interpretation)` merges explicit updates and applies a short answer to the specific pending question. It preserves unresolved questions when a reply is ambiguous or asks for an explanation. `chooseReply(state, intent, candidates)` chooses up to three games, a question that can affect the choice, or a short explanation of the limiting constraint. `createCustomDraft(request, wording)` prepares a brief with a stable ID for the separate submission route.
- **`src/server/llm.ts`** holds the prompt and provider call. `interpretMessage({ message, locale, request, pendingQuestion, recentTurns })` sends the message, the known details and the exact question when present. Include recent turns when the message refers back to them. Return `intent`, `updates`, an optional `answer` about the pending question and short `wording`. A malformed response produces a retry message and preserves the saved request. The local demo can use a stub with the same input and output.

### Catalog, guidance and storage

- **`src/server/catalog.ts`** reads `data/catalog/activities.json`. `searchGames(request)` uses `tags` to find games matching the goal and returns a shortlist. `getGame(id)` resolves the documented instructions and equipment. `checkFit(game, request)` returns supported, conflicting or unknown results for each supplied limit.
- **`src/server/catalog-mcp.ts`** owns the read-only tool boundary. `createCatalogServer()` registers `search_activities`, `get_activity_details` and `check_activity_constraints` over the catalog functions. `lookupGames(request)` searches and checks candidates through MCP in a fixed order. `getGameDetails(id)` fetches the detailed record after the chat chooses a game. Return distinct results for a missing ID, an empty search and an unavailable catalog.
- **`src/server/guidance.ts`** serves an answer that needs professional guidance. `findGuidance(query)` returns a small number of relevant passages with their guide IDs and titles. Ingest the UTF-8 Markdown files listed under `path` in `data/knowledge/sources.json`. Use the guidance to suggest a suitable activity style and adaptation. Add a game card when `checkFit()` finds a documented match.
- **`src/server/custom-requests.ts`** owns SQLite storage. `saveCustomRequest(draft)` inserts the displayed brief under its draft ID and returns the request ID. A unique draft ID makes a retry return the original record. SQLite holds submitted briefs. The browser carries the active conversation and its pending question.

### Data, setup and checks

- **`data/catalog/activities.json`** contains the 361 prepared game records with stable IDs and instructions. **`data/catalog/sources/`** holds archived catalog source PDFs. **`data/knowledge/guides/`** contains the Markdown guidance files listed in `data/knowledge/sources.json`.
- **`tests/conversation.test.ts`** replays a turn that leaves clarification open, a reply that resolves it while correcting another detail, and a repeated custom submission. Use local data and a stubbed model response.
- **`package.json`** defines the development, build and check commands. **`package-lock.json`** pins dependencies. **`tsconfig.json`** sets the TypeScript project options. **`.env.example`** lists the model key and local settings. **`.gitignore`** keeps keys, generated files and the local SQLite database out of Git. **`README.md`** gives the setup and run commands, including the local mode.

### What happens while the chat waits

`handleTurn()` returns the question together with the known request and its target. `Chat.tsx` displays the question, stores the returned state and waits for the next message. The next `sendMessage()` includes that state. For a reply like “Yes, and there are sixteen now,” the LLM interprets both the answer and the count. `applyReply()` attaches “yes” to the stored condition, updates the count, clears the question and hands the updated request back to the catalog lookup.

## Demo conversations

**A room requirement and a change in group size.** A teacher writes, “I have twelve eight-year-olds in a classroom, ten minutes of play time and no equipment. What can we play?” The code finds **Four Corners** and asks, “Can the children use four distinct corners of the room?” If the teacher asks how the game works, show the rules and keep the question pending. When they say, “Yes, and four more children have joined us,” send the known request and pending question with the new message. The LLM interprets the answer and updates the count to **16**. The code keeps the other details and recommends Four Corners with its rules. The catalog lists ages **6–10**, **5–60 players** and **5–10 minutes**. [Catalog record](../data/catalog/activities.json)

**Several fixed limits and a custom request.** A facilitator writes, “I have twenty three-year-olds in a small classroom for seven minutes. There’s no equipment and everyone needs to stay seated.” The code finds no documented game that meets the stated limits. The chat explains the gap and offers a custom request. If the facilitator adds, “Seven minutes is fixed, but we have a second adult,” keep the time limit and add the new detail to the brief. On **Send custom request**, save the brief and return its ID.

Run the demo with the prepared local data and credential-free mode.
