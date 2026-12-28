# Session Eval

Use **Session Inspector** to troubleshoot a session as it runs, or **Evaluate** for a one-time review. Both start a separate conversation on the model you choose. Neither sends your question to the source agent.

## Session Inspector

In the session’s tab bar, choose **+ → Session Inspector**. Pick a model and thinking level, then ask a question. Opening the pane alone doesn’t create a session or call a model.

- “Is the agent waiting for a tool, retrying a failure, or still making progress?”
- “Which calls account for most of the cost? Did prompt caching change?”
- “Compare the tools and instructions before and after compaction. Cite the entries.”

Your first question creates a private **Inspect: …** session beside the source. Reopen the pane to continue that investigation, or expand it into a full session. **Trace** and **Prompt** open the corresponding tabs in Pi’s Session Info. The status in the header refers to the source, not the inspector.

It explains problems by their **root cause**, without being asked for it: where the problem began, what the agent knew then, and the fix at that point rather than where it surfaced. It says what it confirmed, what the record shows and what it infers.

The inspector has the normal Pi tools for its location **plus** `inspect_session`. It can read files, run commands and make requested fixes. It starts with the parent’s session defaults, so its working folder may differ from the source. Only the diagnostic tool is read-only. Working on the same files as a running agent can still affect that agent’s work.

### How diagnostics work

The inspector asks for fresh snapshots, not a copy of the whole conversation or a background stream. The server binds one private inspector to each person and source, checks access on every reading (a large result’s later pages are of the reading they began with), and gets the data from the source worker using the public harness API. The tool doesn’t take a session ID. It defaults to the source’s main conversation and can inspect any subagent by conversation key, archived ones too.

| View | What the agent can check |
| --- | --- |
| `overview`, `agent` | Conversations with their keys, run states, model, location, settings, worker, storage and scheduling |
| `summary` | Every conversation measured: elapsed, model and tool time, calls, failures, cost, peak context; tools and slowest calls |
| `failures` | Flagged tool errors, including failed calls within successful scripts, with the arguments and what the agent said and thought when it made the call |
| `search` | Where any of some words appear: in messages, reasoning, arguments, results or instructions. `order: "oldest"` finds where something began |
| `around` | How an entry came about: the call behind it, the reasoning, the last request, the instructions in effect, the steps before and after |
| `trace`, `entry` | Steps in brief with each call’s arguments, or up to 50 full records |
| `prompt`, `context`, `diff` | Recorded instructions, tools and context at an entry, what changed since another entry, and the currently resolved extensions |
| `tasks`, `data` | Scheduler, task graph, conversation record and diagnostic documents |
| `usage` | Session and conversation usage, including recorded costs and cache statistics |

The model can call the tool directly or from Code Mode: `const {result} = await tools.inspect_session({view: "failures"})`. **Scripts always get the whole result.** The model reads a large one in pages, all of the same reading: repeat the request with `offset: nextOffset` until `nextOffset` is null.

`failures`, `search` and `trace` go through up to 1,024 entries a call. Repeat with `before: result.before` until it is null, even if a page has nothing (`after`, oldest first). `after` alone gives what is new since an entry. `failures` checks recorded error flags, not whether a successful command’s output describes a problem; `search` finds those.

**An archived source** stays readable for an Admin of the place it is in: nobody holds a role in an archived session itself. Its work is frozen, so the inspector takes a copy of its store into its own private folder and opens that read-only. The original is never written or resumed. The names of its subagents aren’t in its record.

Results leave out only image data and the opaque data providers use to resume a response, and say so in their place. They include the model’s reasoning, as Session Info does. Prompts, reasoning and tool output can contain sensitive text: requested evidence becomes part of the inspector chat and is sent to its selected model. Context sizes are estimates (four characters per token, excluding images); reported usage comes from the provider.

## Evaluate

Adds an evaluate icon (`TaskAltIcon`) beside **Copy**, **Fork** and **Handoff** under every finished answer (registered on `chrisbyboston.answer-actions`, `order: 30`).

Clicking it opens a popover with a ready-made prompt, to send as it is or change first, and the model and thinking level that will evaluate. **Evaluate** opens a new session, `Eval: <name>`, already at work. It covers what you asked for and got, what was done, claims the evidence doesn't support, where it went well or badly and why, and what to change.

- The new session starts with none of this one's context. It gets your prompt, where this session's store is, and how to read it: every message, tool call, result, time and cost, also from before a compaction.
- It is made beside this session like any new one there, with the same plugins, tools and session defaults. The model starts at the default for new sessions.
- It evaluates the whole session up to its newest entry when you click, whichever answer you click under. Under a subagent's answer it evaluates the subagent's conversation.
- Edits are for that one evaluation. The default prompt is `prompt.ts`.
- The evaluated session is left as it is: nothing is sent to it.

### Evaluation rules

- Evaluating needs Editor on the session, as Session Info does: the store also holds its agents' instructions.
- A private session's evaluation is private too.
- The store is a file on the machine Pi Roam runs on, so the new session works there: where the session defaults start sessions on another machine, it gets a scratch folder on This device instead.
- The new session is asked to open the store read-only. That is an instruction, not a lock: it has the tools any session has.

### How evaluation works

The evaluated session's worker says where its store is (`worker.ts`). The server checks who asks, makes the session and sends it the message (`server.ts`, `prompt.ts`). The store's layout is Pi Roam's own and not a documented API: the message describes it as of Pi Roam 1.11.0, and the browser test runs the query it gives.

## Verification

```sh
./scripts/check
```

`scripts/eval-inspector` measures on real models how often the inspector names what caused a problem when it isn’t asked to. Run it when `inspect-prompt.ts` or the views change; `--plugin <older checkout>/plugins/session-eval` compares. On 28 December 2026, three trials of each case:

| Model | 0.2.1 | 0.3.0 |
| --- | --- | --- |
| Claude Haiku 5.5, low | 2 of 12 | 11 of 12 |
| GPT-6.3 Astra, high | 8 of 12 | 12 of 12 |
