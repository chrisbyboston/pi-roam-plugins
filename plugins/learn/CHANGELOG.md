# Changelog

## [0.11.0]

- Learn follows the active guest project instead of choosing by name. Keep drafts separate and list shared items for viewers.
- A guest, who has a role in a project and none in Global, has a Learn of their own in that project, also for Learn under an answer. They see no lessons in Global.
- The first lesson ever starts on the first send, in place of an error.

## [0.10.0]

- **Learn** under every finished answer, in any chat: opens a lesson about that answer in a pane at the chat's right, on a phone as a tab. Pressed again it opens the same lesson.
- The lesson starts at once, on the chat's model and in its folder, knowing the chat up to that answer. It is a lesson like any other in the Learn app, and private.

## [0.9.0]

- A press on a file a lesson names opens it: in a pane at the right on a wide screen, as a page over the lesson on a phone. An answer's steps and other things open there too.
- The tutor works in the folder of the repository it teaches, so the files it names are found.
- While a pane needs the room, the sidebar shrinks to its icons.

## [0.8.0]

- Learn's lessons are in a sidebar like Coding's: beside the page on a wide screen, collapsing to icons, and a drawer opened by ☰ or a swipe on a phone.
- Each lesson's row is Coding's own: how long ago it was used or its status, rename, share, archive and delete.
- **Search**, and an **Archive** to restore lessons from.
- **Home** and **Settings** are in the sidebar's foot; a wide screen has no top bar.

## [0.7.0]

- Inline widgets are as tall as their content: no gap below a short one, no scroll inside a tall one.
- A failed answer is one plain message with **Switch model** and **Try again**, in place of a raw provider error per retry.
- Folded phones: the lesson title shows in the top bar (clear of the camera), and the empty message box is one line.
- Typing on a phone: the message box stays above the on-screen keyboard.
- Buttons are at least 44 × 44.
- Fixed: a chat started where the session defaults are private asks for a private session itself.

## [0.6.1]

- Added automatic short lesson titles: on send, `shortTitleFromParts` immediately sets a clean, trimmed topic title (disabling raw-message `nameFromFirstMessage`), and `TUTOR_PROMPT` instructs the tutor to refine it once on turn 1 to a crisp 2–5 word title via `pi__things__workspace__rename`.

## [0.6.0]

- Added a dedicated **`LearnLibrary`** container workspace (`chrisbyboston.learn.library`) so all Learn chats live under `Root → Learn` instead of directly under Root.
- Simplified **Learn’s Chats drawer** to a single tree query (`useWorkspace(libraryId, ["children"])`) instead of watching every Root session for `TutorKind`.
- Simplified **`CodingRailFilter`** to O(1) — hides only the single `LearnLibrary` container row in Coding’s sidebar rail.

## [0.5.1]

- Hid **Learn** chats (`TutorKind`) from the **Coding** app's sidebar rail via a CSP-safe `CodingRailSections` filter (`coding-filter.tsx`), keeping Learn and Coding conversations cleanly separated.

## [0.5.0]

- Switched **Learn** from a split screen to a **single-column explorable-explanation stream** (Distill.pub / Brilliant.org style).
- Replaced `ThingItem` (active only inside Learn via `LearnInlineContext`; Coding transcripts stay unchanged) so interactive HTML widgets (`pi.html-widgets`) and canvas boards (`pi.canvas`) render **directly inline between paragraphs**, with Expand/Compact and Full screen controls and no redundant `< Version 1 >` bar.
- Updated `TUTOR_PROMPT` to weave focused inline visuals right between short explanations.

## [0.4.0]

- Redesigned **Learn** into a full-viewport, single-bar visual learning studio (`chrome: "app"` + `useChrome(false)`).
- Replaced `SessionFrame` inside Learn with direct `Transcript` + `TranscriptDock` + `SessionComposer`, eliminating the extra title bar, `Things · N` button, `Chat` tab bar, and coding telemetry footer.
- Switched the lesson layout to a spacious **Chat (42%) | Hero Visual (58%)** split on desktop and landscape iPad, with a segmented **Chat | Visual** toggle on narrow viewports.
- Added an overlay **Chats** drawer filtered strictly to Learn sessions (`TutorKind`).

## [0.3.0]

- Added **Visual tutor mode** (`chrisbyboston.learn.tutor`, `server.ts`, `worker.ts`) using `thingHarness` to inject visual-first teaching instructions into Learn chats on turn 1 without affecting Coding chats.
- Replaced the wrapped `StartComposer` with a native **Learn** start screen (`AttachDrop` + `TranscriptColumn` + `Composer` + `ModelPicker`) that removes all CSS hiding hacks, sets `opensWith: LearnApp` on every new session, and attaches `TutorKind` before handing over the first message.

## [0.2.2]

- Replaced the start screen prompt with **“What do you want to learn?”** and hid the project/folder picker sentence so every chat works directly without picking a project.

## [0.2.1]

- Added **Learn** as a Home tile beside **Coding** (`HomeParts` `slot: "tile"`).
- Hid the Pi mark logo inside Learn’s start composer for a cleaner chat-first screen.

## [0.2.0]

- Simplified **Learn** into a direct chat interface — removed the `Course` workspace requirement, course creation form, and starter cards.
- Opening **Learn** lands straight in the full-width `StartComposer`.
- The **Visual Stage** side panel now auto-opens as soon as a chat creates a widget or board, with a toggle and count badge in the top bar.

## [0.1.0]

- Initial **Learn** app (`chrisbyboston.learn.app`) and `Course` workspace kind.
