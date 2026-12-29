# Changelog

## [0.7.0]

- Usage moved from the title bar into each chat's message box, beside its model picker, so chats side by side each show their own. Pressing it marks that chat's provider as **This chat**, also from a side pane.
- The title bar no longer has an overview outside chats: **Provider usage…** in the command menu opens it.
- The title bar's fit to Roam Duo moved to the Roam Duo plugin.

## [0.6.0]

- Accept fresh provider- and machine-bound post-ACP Muse observations from Named Agents, update open quota views, and prevent slower polls from overwriting them. Preserve legacy Google dashboard helpers during migration.

## [0.5.1]

- Treat Muse’s explicit no-usage response after reset as an empty window, not a failed login or stale allowance.
- Retire expired bars, match used and remaining precision, and identify xAI’s prepaid balance.

## [0.5.0]

- Meta: linked Muse Code subscription limits and reset times, separate from direct API billing.

## [0.4.0]

- Google AI Ultra: optional Antigravity (agy) five-hour and weekly availability and reset times, independent of third-party usage.

## [0.3.0]

- xAI OAuth: Grok included credits, reset and additional usage.
- Refuseless: optional account-bound dashboard for prepaid balance and monthly spend. Upgrade the CUA reader to `pi-dashboards.py` for both this and Google (see README).

## [0.2.0]

- Google AI Ultra plan: the monthly third-party allowance left, its reset and each model's share of use.
- Fireworks: this month's spend against the account's spend limit, and why an account is paused.
- Compatible endpoints say why their balance can't be read.

## [0.1.0]

- Initial release: Anthropic OAuth, OpenAI Codex OAuth and OpenRouter usage adapters, server-side TTL cache and backoff state machine, title bar status chip, Provider Usage modal route, `⌘K` command and read-only session agent tool.
- Optional account-pinned AI Studio Prepay reader for Google in a dedicated Omarchy CUA desktop: independent prepaid balance and monthly project headroom, Pacific resets, auto-reload status, 30-minute refresh and stale handling.
