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

- **[`named-agents`](plugins/named-agents/)** (`chrisbyboston.named-agents`) — Start a fresh Coding chat with Opie or an exported Dispatch role. Optionally delegate whole tasks to Antigravity and Muse Code over ACP.

- **[`answer-actions`](plugins/answer-actions/)** (`chrisbyboston.answer-actions`) — Owns the single `AnswerFoot` replacement and exposes the `AnswerActions` registry so multiple plugins can add buttons beside **Copy** without conflicting.
- **[`fork-chat`](plugins/fork-chat/)** (`chrisbyboston.fork-chat`) — Registers a fork icon (`CallSplitIcon`) with `answer-actions` to create a new chat named `<Original Name> (1)` (incrementing `(2)`, `(3)`, etc.) with the history copied up to that answer.
- **[`handoff-chat`](plugins/handoff-chat/)** (`chrisbyboston.handoff-chat`) — Registers a handoff icon (`SubdirectoryArrowRightIcon`) with `answer-actions` that summarizes the chat up to that answer in Pi Roam's structured compaction format into a fresh session, on the model and thinking level you pick. The new chat is named after what it is for, and starts at once on what you type.
- **[`session-eval`](plugins/session-eval/)** (`chrisbyboston.session-eval`) — Open **+ → Session Inspector** for a private, resumable chat about a session’s live diagnostics with your normal tools and a model you choose. For a one-time review, use **Evaluate** under a finished answer and edit the suggested prompt if needed.
- **[`session-watchdog`](plugins/session-watchdog/)** (`chrisbyboston.session-watchdog`) — Interrupt one stuck command without stopping the agent, see when a command has gone quiet, and optionally give commands a default timeout.
- **[`model-shortlist`](plugins/model-shortlist/)** (`chrisbyboston.model-shortlist`) — Choose which models the model pickers list, instead of every model your providers offer.
- **[`provider-usage`](plugins/provider-usage/)** (`chrisbyboston.provider-usage`) — Shows remaining quotas, Google AI Studio prepaid balances and monthly project caps, reset countdowns, extra usage/credits and available reset grants for your signed-in inference providers below each chat's message box, in a modal, `⌘K` command and read-only session agent tool.
- **[`github-mcp`](plugins/github-mcp/)** (`chrisbyboston.github-mcp`) — Connects agents to GitHub's hosted MCP server with personal access tokens kept in Pi's vault, a different GitHub account for each project if you like. Nothing runs locally, and sign-ins survive restarts.
- **[`slack-mcp`](plugins/slack-mcp/)** (`chrisbyboston.slack-mcp`) — Connects agents to Slack's hosted MCP server as you, through an internal Slack app of your own, a different Slack account for each project if you like. Secrets and tokens stay in Pi's vault, and signing out cancels them at Slack.
- **[`model-relay`](plugins/model-relay/)** (`chrisbyboston.model-relay`) — For developing plugins: lets a test Pi on the same machine use the model providers signed in to this one, which sends the requests itself, so no key or token leaves it.
- **[`learn`](plugins/learn/)** (`chrisbyboston.learn`) — A chat app that teaches any subject, concept or repository, with interactive widgets in line with the words. **Learn** under any answer opens a lesson about it in a pane beside the chat (needs `answer-actions`).
- **[`dictation`](plugins/dictation/)** (`chrisbyboston.dictation`) — A microphone button beside **+** in the composer that dictates prompts through a speech-to-text service of your own.
- **[`bookmarks`](plugins/bookmarks/)** (`chrisbyboston.bookmarks`) — Your X bookmarks via the official X API v2 (OAuth 2.0 PKCE) as an X-style feed; press any post to start a private chat with its full text, links, article, quote, and media already attached.
- **[`todos`](plugins/todos/)** (`chrisbyboston.todos`) — A todo list where every todo is a chat with an agent that starts on it at once. Type one from any page with `Ctrl+J` / `⌘J`.
- **[`s3-backup`](plugins/s3-backup/)** (`chrisbyboston.s3-backup`) — Lets Pi's own backup write every session to an S3 bucket, keeps the backup of a session you delete, and brings single sessions back.
- **[`guest-home`](plugins/guest-home/)** (`chrisbyboston.guest-home`) — Someone with a role in a project or chat, and none in Global, starts in Coding there instead of on a Home listing apps they can't use.
- **[`roam-duo`](plugins/roam-duo/)** (`chrisbyboston.roam-duo`) — Fits Pi's title bar to the Roam Duo iPhone app: a way Home on pages without one, such as Plugins, and room beside the camera.

## Checks

Run the authoritative deterministic check suite (TypeScript, Biome, Pi Roam plugin rules, test layer discovery, Python unit tests, Node unit and property tests, all discovered TLA+ specs with their mutants, hermetic server E2E, and headless Chromium UI tests):

```sh
npm run check
./scripts/check
```

It needs no running Pi Roam, no signed-in model provider, and no model quota; deterministic tests are prevented in code from reaching a live provider. It needs Chromium and Java 11+, Docker or Podman (for TLC, which `scripts/check-tla` downloads once, pinned by checksum).

Checks run here by default. To delegate both commands to a trusted executable on your `PATH`, set `git config --local pi-roam-plugins.checkRunner <executable>` once per clone (all its worktrees). The runner starts in the repository root and must check the current files, including uncommitted edits. Its output and exit status are the result; a runner failure never falls back to a second run. Use `PI_ROAM_CHECK_LOCAL=1 npm run check` for one local run, or `git config --local --unset pi-roam-plugins.checkRunner` to opt out. This only affects the full deterministic check.

For a quick static-only check (TypeScript, Biome and Pi Roam's plugin rules) over every plugin or only the folders you name:

```sh
npm run check:code
npm run check:code -- plugins/<plugin-name>
./scripts/check-code plugins/<plugin-name>
```

It installs the versions `package-lock.json` pins (TypeScript, Biome, and the Pi Roam the plugins are checked and tested against) when they are missing. Don't use a `tsc` or `biome` from elsewhere: other versions report other things. In a plugin's folder, `npm run format` formats it. A new plugin copies its `tsconfig.json`, `biome.json` and `scripts` from another one here and lists no `devDependencies`. After updating Pi Roam: `npm install --save-exact --save-dev @earendil-works/pi-roam@<version>`.

### Stress and live-model suites

Timing-sweep and many-round concurrency tests (deterministic, offline):

```sh
npm run stress
```

Tests that require a real model and all discovered `plugins/*/evals/run.ts` runners (`PLUGINS_MODEL=<provider>/<model>[:<thinking>]` picks another; run `./scripts/eval-handoff` or `./scripts/eval-inspector` to pass flags):

```sh
npm run eval
```

`npm run eval` needs Pi Roam running on this machine with the `model-relay` plugin and a signed-in model provider, and counts toward its quota.

### Test layers

Every test file is discovered by its path and filename; a test file that fits no layer fails `npm run check`:

| Layer | Location & pattern | Timeout | Suite |
|---|---|---|---|
| Python unit | `plugins/<plugin>/test/<name>_test.py` | 15 s | `npm run check` |
| Unit | `plugins/<plugin>/test/<name>.test.ts` (single dot) | 10 s | `npm run check` |
| Property | `plugins/<plugin>/test/(<name>.)?property.test.ts` | 15 s | `npm run check` |
| TLA+ | `plugins/<plugin>/spec/<Name>.tla` + `<Name>.cfg` + `Mutant*.cfg` (`\* expect: ...`) | — | `npm run check` |
| Server E2E | `plugins/<plugin>/test/(<name>.)?e2e.test.ts` | 45 s | `npm run check` |
| Browser E2E | `plugins/<plugin>/test/(<name>.)?browser.test.ts` (`.tsx` with JSX) | 60 s | `npm run check` |
| Stress | `plugins/<plugin>/test/(<name>.)?stress.test.ts` | 120 s | `npm run stress` |
| Eval (live model) | `plugins/<plugin>/test/(<name>.)?eval.test.ts` and `plugins/<plugin>/evals/run.ts` | 120 s | `npm run eval` |

## License

MIT — see [LICENSE](LICENSE).
