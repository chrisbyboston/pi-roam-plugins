# Handoff Chat

Adds a handoff icon (`SubdirectoryArrowRightIcon`) beside **Copy** and **Fork** under every finished answer (registered on `chrisbyboston.answer-actions`, `order: 20`).

Clicking it opens a compact popover asking for an optional one-line focus/intent describing what you plan to do in the new chat. When submitted, it:

1. Reads Durable's active fork-aware context up to and including that answer (`conversation.context(ctx, { at })`) without disturbing the original session.
2. Serializes the messages using Pi Roam's compaction style (stripping system messages and thinking blocks) with the structured checkpoint format (`Goal`, `Constraints & Preferences`, `Progress`, `Key Decisions`, `Next Steps`, `Critical Context`).
3. If you entered a focus line, adds an explicit keep-vs-drop directive so the summary prioritizes details needed for that intent and drops unrelated dead ends and verbose tool noise.
4. Creates a fresh session in the same parent workspace named `<base> (handoff N)` under a per-parent lock, generates the summary in an unregistered helper conversation on the **new** session's worker (using its real configured model and credentials), and writes a native `pi.reset` marker (`"Context handed off"`) to its main conversation.
5. Opens the fresh session idle and ready for your next message.

Under a subagent's answer it hands off the subagent's conversation, and the new chat starts with the subagent's model and working folder.

## Verification

From the repository root:

```sh
./scripts/check
```

Runs `pi-roam plugin check`, seeded property-based tests (`prompt.property.test.ts`), orchestrator unit tests (`orchestrator.test.ts`), a hermetic server E2E test using `TEST_MODEL_PROVIDER` (`e2e.test.ts`), and headless Chromium tests of the popover (`browser.test.ts`) and of a handoff from a subagent's pane (`subagent.browser.test.ts`).
