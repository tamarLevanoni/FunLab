# FunLab project specification

FunLab helps teachers, facilitators, and caregivers find documented, screen-free games for groups of children. Describe a group to get up to three documented games, with any details to check before playing.

## What users can do

- **Find games for a group.** Describe the children’s age or grade, group size, available time, equipment, setting, and any accessibility needs. FunLab uses the same age ranges for grades in chat and in game sources. Third grade means ages 8–9. Cards show group size, time, age, equipment, and setting where available. Space requirements and fit notes are visible without opening the card. Select **How to play** to reveal the documented instructions.
- **Check a specific game or ask how to play.** Ask whether a named game fits the group, or request the documented rules for a game by name or by referring to an earlier suggestion. A direct request for rules opens the card’s instructions immediately.
- **Share a game.** An open card links to a standalone game page in a new tab. The page shows the complete instructions, equipment, and space requirements from the catalog. Use **Copy game link** to share the page by its game ID.
- **Ask for guidance.** Get a practical suggestion for what to say or do, with a link to the guide below it. FunLab also searches for a game when play could help the group. Suggested games appear side by side and scroll horizontally on narrow screens.

A short description of a group can start a search. Users can ask for game rules and facilitation advice in the same message. FunLab returns the part it can verify when the other part needs a clarification or a source is unavailable.

The interface and source materials are in English. Direct conversational replies use the user’s language. A card in a reply to a Hebrew message uses **איך משחקים?** and **לעמוד המשחק**.

## How FunLab checks fit

FunLab excludes known conflicts with required conditions, such as too many players, too little time, or rules that eliminate players when the group asks for no elimination. When the catalog lacks details, a plausible game can still appear with a note about what to check. For example, Four Corners can appear immediately with “four identifiable corners” listed under space requirements.

Gemini treats goals such as learning names as preferences unless the user makes them mandatory. It checks the rules and setup of up to 20 likely games. A guide can add up to four games for review. Documented matches rank ahead of unresolved requirements, and an uncertain objective stays visible as a note. The chat can explain a card’s notes or why a search found no match.

## How follow-ups work

Corrections take effect on the next search. A withdrawn detail is removed from the current group facts, and earlier messages stay in the transcript. Users can refer to a previous card, ask for rules, or ask for more ideas.

Open searches skip games already recommended in the conversation, including cards with details still to check. A direct request about a specific game can show it again.

Retrying the same submission returns its saved reply if it already completed. A new submission can intentionally repeat the same words.

Each chat tab has its own conversation. Refreshing the page starts a new one.

## How the system is put together

- **Next.js** serves the chat and sends each message to Temporal.
- **Temporal** runs one workflow per conversation. It processes one message at a time and saves the updated facts and conversation history once the reply is ready.
- **The turn handler** applies group updates from Gemini, then runs any requested catalog and guide tools and formats their results. If Gemini requests no lookups, the handler returns its conversational text.
- **The catalog** holds documented game rules and requirements. The Worker calls the catalog functions directly to read rules and check group constraints before recommending games.
- **The guidance library** contains [professional guides](../data/knowledge/sources.json) on child development, social skills, and game facilitation. The Worker searches a generated index and verifies excerpts against the guide text. If guidance is unavailable, the catalog can still return game recommendations.

See the [README](../README.md) for setup, operation, and verification commands.
