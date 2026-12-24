# pi-roam-plugins

Community plugins for [Pi Roam](https://earendil.com/), licensed under the MIT License.

## Structure

Each plugin lives in its own folder under `plugins/` with its own `plugin.json`, `plugin.ts`, facets, and docs:

```text
plugins/
  <plugin-name>/
    plugin.json
    plugin.ts
    ...
```

## Installing a plugin

From a local clone, point Pi Roam at a plugin folder:

```sh
pi-roam plugin install ./plugins/<plugin-name> --yes
```

Or copy/link it into your Pi's plugin root (`~/.config/pi/plugins/` or `~/.config/pi/server/<name>/plugins/`) and run `pi-roam apply`.

## Plugins

- **[`answer-actions`](plugins/answer-actions/)** (`chrisbyboston.answer-actions`) — Owns the single `AnswerFoot` replacement and exposes the `AnswerActions` registry so multiple plugins can add buttons beside **Copy** without conflicting.
- **[`fork-chat`](plugins/fork-chat/)** (`chrisbyboston.fork-chat`) — Registers a fork icon (`CallSplitIcon`) with `answer-actions` to create a new chat named `<Original Name> (1)` (incrementing `(2)`, `(3)`, etc.) with the history copied up to that answer.
- **[`handoff-chat`](plugins/handoff-chat/)** (`chrisbyboston.handoff-chat`) — Registers a handoff icon (`SubdirectoryArrowRightIcon`) with `answer-actions` that asks for an optional focus/intent line, summarizes the chat up to that answer in Pi Roam's structured compaction format, and opens a fresh session with a native `pi.reset` marker named `<Original Name> (handoff 1)`.

## Checks

Run the full check suite (manifest checks, unit/property-based tests, orchestrator cleanup tests, hermetic server E2E, and real headless Chromium UI click E2E):

```sh
./scripts/check
```

Note: `plugins/fork-chat/spec/ForkChat.tla` has not yet been run through TLC because `java` / `tla2tools.jar` is not installed on this machine.

## License

MIT — see [LICENSE](LICENSE).
