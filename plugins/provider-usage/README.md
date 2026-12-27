# Provider Usage

Shows remaining subscription quotas, reset countdowns, extra usage/credits and available reset grants for your signed-in Pi Roam inference providers.

## What it adds

- **Title bar chip**: Pinned immediately before your account, outside the `⋯` menu. In a chat, it shows the selected provider’s logo and lowest remaining percentage across its shared limits and any active limit naming that exact model. Switching chats or changing the model updates it. If there’s no fresh reading for that provider, the chip omits the percentage rather than showing another provider’s quota. Outside chats it shows an overview of shared limits. Click it to see all providers, with the active one first and marked **This chat**. The plugin replaces `TitleBarView` to position this one item and delegates the rest to Pi’s built-in layout. On Roam Duo it uses the camera-safe width instead of the zero-width title bar reported by the host.
- **Provider Usage modal** (`?modal=chrisbyboston.provider-usage.usage`, also opened via **⌘K → Provider usage…**): One card per provider with remaining percentages, progress bars, human-readable reset countdowns and local reset times, extra usage/credits, available reset grants, freshness/backoff notices and a **Refresh** button.
- **Read-only agent tool** (`chrisbyboston__provider_usage__status`): Lets a session's agent inspect remaining quotas and reset times for the model providers that session is allowed to use.

## Supported providers & how usage is fetched

API requests run strictly on the Pi Roam server using the credentials already stored in Pi Roam's Secrets vault (auto-refreshed under Pi Roam's OAuth lease). Tokens never leave the server and never appear in errors, logs or browser state.

| Provider | Sign-in method | Endpoint & fields read |
| --- | --- | --- |
| **Anthropic** (`pi.providers.anthropic`) | Subscription (`oauth`) | `GET https://api.anthropic.com/api/oauth/usage?cedar_ember=1` (+ cached `/api/oauth/profile`). Reads 5h session window, 7d weekly window, structured per-model `limits`, `extra_usage` and `cedar_ember` reset grants. |
| **OpenAI Codex** (`pi.providers.openai-codex`) | Subscription (`oauth`) | `GET https://chatgpt.com/backend-api/wham/usage` with `ChatGPT-Account-Id` decoded from the OAuth JWT. Reads 5h/7d windows, `additional_rate_limits`, `code_review_rate_limit`, `credits` and `rate_limit_reset_credits` — no `codex` binary needed. |
| **OpenRouter** (`pi.providers.openrouter`) | API key or OAuth | `GET https://openrouter.ai/api/v1/key`. Reads key credit limit, remaining balance, reset cadence and daily/weekly/monthly spend. |
| **Google Gemini** (`pi.providers.google`) | API key with explicit AI Studio binding | Optional local CUA bridge reads the signed-in dashboard. Prepaid USD balance and auto-reload come from Billing; monthly USD used/limit/remaining and reset are a separate project window from Spend. |

Providers without a quota/usage API (including unbound Gemini API keys, Anthropic/OpenAI API keys, compatible endpoints or Radius) are listed quietly under **Without a usage API** with an explanation.

## Optional Google AI Studio Prepay bridge

AI Studio does not expose Prepay through the model key. This is an opt-in, read-only reader for **one** Google provider, one billing account and one project. The association is configured by the owner, not inferred from the API key. Verify the project belongs to that account and update the binding if you change the key/project. All callers with the permissions below will see the bound figures. No site cookies, Google login tokens, page dumps, account IDs or email addresses are sent back to Pi.

1. Provision `personal-provider-usage` in Palm’s `infra/vars/cua-desktops.yml` as an always-on role on loopback port 43174. Use the **same pinned `palm/cua-personal:omarchy` image** as the other personal desktops, with independent `personal-provider-usage_home` and `personal-provider-usage_token` volumes and the private read-only vault binding. Apply Palm’s `cua-desktops-omarchy.yml`. Do not use a generic `local:` sandbox or copy another desktop’s profile. The Pi server user needs `cua-desktop` and `cua` on PATH. Verify the name and port with `cua-desktop ls`, then install or update the reader from this plugin folder:

   ```sh
   cua-desktop up personal-provider-usage
   cua-desktop reserve personal-provider-usage cua sb exec --embedded -i --user cua direct:127.0.0.1:43174 -- sh -c 'umask 077; cat > /home/cua/pi-google.py' < bridge/google.py
   ```

2. In the **private data directory** from `pi-roam paths --json` create `provider-usage-google.json` (mode 0600). Use the Google thing ID, signed-in email, billing ID from [Billing](https://aistudio.google.com/billing) and project ID from [Spend](https://aistudio.google.com/spend). Do not commit this file. Example only:

   ```json
   {"provider":"YOUR-GOOGLE-THING-ID","space":"direct:127.0.0.1:43174","email":"you@example.org","billing":"ABC123-123ABC-123456","project":"my-project"}
   ```

3. Open Provider Usage and refresh. Open `personal-provider-usage` in Cua Duo. Set up or unlock the desktop’s encrypted keyring, sign in to Bitwarden and Google, finish any verification, then refresh again. The guest uses `/home/cua/.config/chromium` with the bundled Bitwarden extension and GNOME Secret Service. Use English AI Studio and USD billing. Delete the JSON file to disable the bridge.

Each read takes the local `cua-desktop reserve personal-provider-usage` lock and runs the helper as `cua` in exactly `direct:127.0.0.1:43174`. Only email, billing ID and project ID go to the guest on stdin. It verifies the profile, document URL, account and Prepay label, reads the dashboard via accessibility and closes its own single-tab windows. A sign-in prompt stays open for the owner. No host browser, remote fallback, cookies, API keys, screenshots or new network listeners are needed.

Successful readings are cached for 30 minutes while the view is in use; the regular 3-minute poll picks up the next due read. Refresh can request an earlier read. Google’s posted amounts may lag usage. A failed check keeps the last in-memory sample flagged stale and excludes it from the title bar. An unreadable Spend panel leaves the verified balance intact with a cap-unavailable note. The first-of-month reset is calculated in Pacific time only when the dashboard confirms that rule. This UI integration can break if Google changes its labels or redirects; it never estimates credits from tokens or combines promotional credits with Prepay.

## Caching, rate limits & safety

- **Zero background polling when idle**: Periodic refreshes (every 3 minutes) run only while a browser tab or client holds the `ProviderUsage` view.
- **Single-flight deduplication**: Concurrent tabs, users or sessions viewing the same provider coalesce into one upstream request.
- **Rate-limit backoff & stale retention**: Respects upstream `Retry-After` headers and applies exponential backoff on transient failures, retaining the last known snapshot marked stale instead of blanking out the UI.
- **Origin pinning**: Refuses redirects (`redirect: "error"`) and skips official usage endpoints when a provider is configured with a custom non-official `baseUrl` proxy.
- **Permission isolation**: Each person sees only providers they have `read` access to; each session worker sees only providers it has `use` access to.

## Installing

```sh
pi-roam plugin install ./plugins/provider-usage --yes
```
