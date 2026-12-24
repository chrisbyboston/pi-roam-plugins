# Handoff Chat

Adds a handoff icon (`SubdirectoryArrowRightIcon`) beside **Copy** and **Fork** under every finished answer (registered on `chrisbyboston.answer-actions`, `order: 20`).

Clicking it opens a compact popover asking for an optional one-line focus/intent describing what you plan to do in the new chat. When submitted, it:

1. Reads Durable's active fork-aware context up to and including that answer (`conversation.context(ctx, { at })`) without disturbing the original session.
2. Serializes the messages using Pi Roam's compaction style (stripping system messages and thinking blocks) with the structured checkpoint format (`Goal`, `Constraints & Preferences`, `Progress`, `Key Decisions`, `Next Steps`, `Critical Context`).
3. If you entered a focus line, adds an explicit keep-vs-drop directive so the summary prioritizes details needed for that intent and drops unrelated dead ends and verbose tool noise.
4. Creates a fresh session in the same parent workspace named `<base> (handoff N)` under a per-parent lock, generates the summary in an unregistered helper conversation on the **new** session's worker (using its real configured model and credentials), and writes a native `pi.reset` marker (`"Context handed off"`) to its main conversation.
5. Opens the fresh session idle and ready for your next message.

Under a subagent's answer it hands off the subagent's conversation, and the new chat starts with the subagent's model and working folder.

A chat longer than is sent to the model (500,000 characters) gives up tool output first, never what was said: rules and decisions are often at its start. The model that summarizes has no tools: a chat can hold text that gives orders.

## Verification

```sh
./scripts/check         # its tests, on a real model
./scripts/eval-handoff  # how good its summaries are, on several
```

The tests ask what any summary worth having gets right. The eval (`evals/`) asks how good summaries are: it hands off made-up chats, each built around something that goes wrong in handoffs, then asks the new chat what a person would need it to know. An answer is right, missed, wrong or made up, and costs what that would cost the person. Run it when the prompt changes, or what is sent; it compares with `evals/baseline.json`, and `--save` replaces that. `--control` asks with no handoff at all: every answer should be "unknown".

Both use the providers signed in to this machine's Pi, through the `model-relay` plugin there, and count toward their limits.
