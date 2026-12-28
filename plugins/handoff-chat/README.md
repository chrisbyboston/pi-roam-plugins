# Handoff Chat

Adds a handoff icon (`SubdirectoryArrowRightIcon`) beside **Copy** and **Fork** under every finished answer (registered on `chrisbyboston.answer-actions`, `order: 20`) to open **sidequests** right beside your chat.

## How it works

1. **Instant sidequest pane (no blocking popover):** clicking the handoff icon immediately opens a new vertical sidequest column to the right inside the **Sidequests** side pane (`pi.coding` `SessionParts` entry, `keepMounted: true`). On a phone, one column shows at a time with a prev/next switcher.
2. **Summarize on send:** type your first prompt (and optionally pick another model or thinking level) directly in the new column. When you press Send, Handoff Chat runs the intent-guided summarization right inside that column while your main chat and sibling sidequests remain free.
3. **Infinite vertical nesting:** every live sidequest column scopes `answer-actions` to its own session (`data-transcript-session`), so clicking Handoff inside Sidequest 1 opens Sidequest 2 immediately to its right in the horizontally scrolling strip — forever.
4. **Durable parent & root lineage:** every sidequest records its immediate parent (`parentSession`, `parentConversation`, `parentEntryId`, `parentTimestamp`, `parentSnippet`) and original root (`rootSession`, `rootConversation`, `rootEntryId`, `depth`) in a server-side Chord table (`version: 1`). Breadcrumbs jump to the exact parent response (`~c/<conversation>/~entry/<entry>`) or scroll straight to an open column.
5. **Sidebar directory tree & sharing inheritance:** unpromoted sidequests live in the same parent workspace as their parent (inheriting `shared`/Private and project permissions) and are nested like a collapsible directory tree under their parent row in Coding's sidebar. Closing a column only hides it; the compact `↳ N` chip under the spawning answer reopens it.
6. **Promote with read-only origin link:** promoting a sidequest (from the column header, placed session header, or sidebar row menu) lets you rename it and move it to any workspace you can create sessions in. Promotion surfaces it as a standalone chat while keeping its origin link read-only.
7. **Cascading archive & delete:** archiving or deleting a parent session cascades to all unpromoted descendant sidequests, stopping strictly at any promoted node (so promoted chats and their subtrees stay alive, showing `Archived` or `Deleted` on their read-only origin link). Moving a parent workspace never cascades.

## Details

- Reads Durable's active fork-aware context up to and including that answer (`conversation.context(ctx, { at })`) without disturbing the original session.
- Serializes messages using Pi Roam's compaction style (stripping system messages and thinking blocks) into the structured checkpoint format (`Goal`, `Constraints & Preferences`, `Progress`, `Key Decisions`, `Next Steps`, `Critical Context`), prioritizing what matters for your first prompt.
- Runs summarization in an unregistered, tool-less ownerless helper conversation on the **new** session's worker (thinking capped at `low`), writes a native `pi.reset` marker (`"Context handed off"`), renames from the summary's title unless renamed manually, and sends your first prompt.
- Client retries and double-clicks sharing a `clientRequestId` are deduplicated idempotently per signed-in person.
- All lineage reads/writes enforce per-caller `SessionAccess` / `Gives` authorization; unauthorized callers never see private sidequest titles, snippets, or existence.
- Purely a person-facing UI workflow: exposes no tools or prompt context to agents or subagents. (Handing off a subagent's answer when you click the icon inside a subagent pane still inherits that subagent's model and folder.)

## Verification

```sh
./plugins/handoff-chat/spec/check.sh  # TLA+ model check + 3 refuted mutants
./scripts/check                       # unit, property-based, server E2E, Chromium E2E
./scripts/eval-handoff                # summary quality evals on real models
```
