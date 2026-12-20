# FunLab project specification

FunLab helps teachers, facilitators, and caregivers find documented, screen-free games for groups of children. They describe the group in a chat and get up to three expandable game cards, a question that helps confirm a match, or a clear message when the catalog cannot confirm a fit.

## What users can do

- **Find games for a group.** Describe the children’s age or grade, group size, available time, equipment, setting, and any accessibility needs. Cards show documented group size, time, age or grade, equipment, and setting where available. Space requirements and unverified preferences are visible without opening the card. Select **How to play** to reveal the documented instructions.
- **Check a specific game or ask how to play.** Ask whether a named game fits the group, or request the documented rules for a game by name or by referring to an earlier suggestion. A direct request for rules opens the card’s instructions immediately.
- **Share a game.** An open card links to a standalone game page in a new tab. The page shows the complete instructions, equipment, and space requirements from the catalog. Use **Copy game link** to share the page by its game ID.
- **Ask for guidance.** Get advice on choosing, facilitating, or adapting an activity. When a guide supports the answer, FunLab shows a verified excerpt and names the source.

A short description of a group can start a search. Users can ask for game rules and facilitation advice in the same message. FunLab returns the part it can verify when the other part needs a clarification or a source is unavailable.

The interface and source materials are in English. Direct conversational replies use the user’s language. A card in a reply to a Hebrew message uses **איך משחקים?** and **לעמוד המשחק**.

## How FunLab checks fit

FunLab checks the group’s requirements against the [activity catalog](../data/catalog/activities.json). It stores ages, grades, and group size as minimum and maximum bounds. An exact value uses the same bound twice, and a missing bound on an open range is stored as `null`. The documented range must cover the group’s range. For children aged 8, 6, and 4, a game with a minimum age of 7 is ineligible. If the user supplies both age and grade, FunLab checks the measures the source documents. A preference by itself cannot satisfy a required audience check. The catalog currently lacks the structured data needed to verify accessibility needs.

A time budget sets the maximum play duration. The requested time window can also specify a minimum play duration. A game documented at 5–10 minutes fits an 8-minute budget or a requested duration of 8–12 minutes.

For each required goal or play mechanic, FunLab checks for a supporting passage in the game’s rules. Open searches also consider related wording for common play formats. When rules need review, FunLab keeps up to 20 games ranked by the request and can add up to four more based on a playable feature from a guide. The game’s rules must support that feature for the guide to bring it into the results or move it up. FunLab ranks confirmed games by the user’s preferences, flags preferences it could not verify, and uses verified guide support to break ties.

FunLab checks the setting against a fixed set of catalog labels. A venue named by a source applies to that setting. It accepts any documented equipment alternative and skips optional items when checking fit.

If no game is ready to recommend, FunLab groups the missing details for up to three equally suitable candidates with the fewest outstanding checks. Multiple venue checks are numbered, so the user can answer individually or confirm all at once. FunLab reuses verified rule quotes after clarification when the objectives stay the same and the quotes still appear in the rules. When FunLab cannot confirm a match, the reply can identify a catalog constraint or missing support in the rules. A follow-up asking why can use the saved explanation without running the search again. Submitting a request for a custom activity is a planned feature.

## How follow-ups work

FunLab keeps the current group details and earlier messages in the same conversation. Corrections take effect on the next check, and other details carry forward. A withdrawn detail is removed from the current group facts, and the earlier messages stay in the transcript. Users can ask what an earlier question means, refer to a previous suggestion, or confirm a venue requirement after discussing something else. FunLab asks for clarification when the reference is ambiguous. A venue confirmation applies to the game and location it was given for. Moving to a new location clears those confirmations.

Open searches exclude game cards already shown in the conversation. A direct request about a specific game can show it again. If the catalog has no additional verified matches, FunLab says so.

Retrying the same submission returns its saved reply if it already completed. A new submission can intentionally repeat the same words.

For example, a teacher asks if 12 eight-year-olds can play Four Corners in a classroom in 10 minutes with no equipment. FunLab asks whether the room has four identifiable corners. The teacher can ask how to check, request the rules, then confirm the room and say four more children have joined. FunLab checks the game for 16 children using the confirmed room details.

Each chat tab has its own conversation. Refreshing the page starts a new one.

## How the system is put together

- **Next.js** serves the chat and sends each message to Temporal.
- **Temporal** runs one workflow per conversation. It processes one message at a time and saves the updated facts and conversation history once the reply is ready.
- **The turn handler** applies the facts and intent Gemini identifies, consults the catalog or guides as needed, and formats one reply.
- **The catalog** holds documented game rules and requirements. The Worker reads it through a local, read-only MCP service and checks group constraints before recommending games.
- **The guidance library** contains [professional guides](../data/knowledge/sources.json) on child development, social skills, and game facilitation. The Worker searches a generated index and verifies excerpts against the guide text. If guidance is unavailable, the catalog can still return game recommendations.

See the [README](../README.md) for setup, operation, and verification commands.
