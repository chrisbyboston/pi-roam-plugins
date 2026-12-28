# Bookmarks

Your X bookmarks inside Pi Roam as an X-style feed. Press any post to open a composer with the post already attached—its full text, expanded links, X Article body, link card, poll, quoted post, replied-to post, and up to four photos or video stills—so you can immediately ask an agent to check a claim, summarize, or build a prototype.

## Quick start

1. Install the plugin in Pi Roam:
   ```sh
   pi-roam plugin install ./plugins/bookmarks --yes
   ```
2. On Pi Roam Home, select **Bookmarks** (admin only). You can also use the app switcher.
3. Copy the callback URL shown in **Your X developer app** (it ends in `/x/pi.auth/callback`).
4. In the [X Developer Console](https://console.x.com):
   - Create or open a Project and App under your own X account (needed for X's Owned Read rate).
   - Enable **OAuth 2.0** with **Read** permission (Web App / confidential client, or Native App / public client).
   - Add the exact callback URL from step 3.
   - Set **Website URL** to any public URL you own (for a personal Pi, `https://x.com/<yourhandle>` works).
   - Add prepaid Pay-Per-Use credits and set a monthly spend cap.
5. Paste the **Client ID** (and **Client secret** if your app is a confidential Web App), click **Save**, then click **Sign in to X**.

## How it works

- **Read-only OAuth 2.0 PKCE:** Requests only `tweet.read`, `users.read`, `bookmark.read`, and `offline.access`. Pi cannot post, like, or modify your bookmarks. Your client secret and rotating single-use refresh tokens stay in Pi's `Secrets` vault and are never sent to browser pages or agents.
- **Private to Pi admins:** Only Pi admins can view bookmarks, sync from X, or configure the X app. Bookmark chats live in a private `Bookmarks` workspace separate from Coding sessions.
- **Latest saves first:** The feed follows X’s bookmark order, not the date each post was published. Refresh checks X and returns to the top; automatic checks leave your reading position alone.
- **Low-cost incremental sync:** Automatic refreshes on tab focus first run a 1-bookmark head probe (`max_results=1` with no expansions—1 Owned Read resource) and stop immediately when nothing new was saved. When new bookmarks arrive, catch-up grows from small pages (`5 → 20 → 100`) until aligned with your local store.
- **In your language:** Posts in another language are translated as they come near the screen, with **Show original** above each. X's API offers no translations, only each post's language, so a model translates them: Claude Haiku 5.5, GPT-6 Luna or Gemini 3.5 Flash-Lite where a provider signed in to Pi offers one, else the model new chats start on. A post's text goes to that provider once and the translation is kept. Your language is Pi's, or the browser's. Posts read before 0.2.0 have no language from X, so only those in another script (Japanese, Russian) are noticed. Chats still get the original. Providers with an address or models of your own can't be used for this.
- **Local persistence & X API limits:** X's bookmarks endpoint returns at most your ~800 most recent bookmarks and can occasionally omit `meta.next_token` early when deleted posts appear on a page. Bookmarks already captured in Pi stay stored locally even if X stops returning older pages or older saves roll past X's 800-post window.
- **No third-party browser requests:** Avatars, photos, GIFs, and MP4 videos are proxied through Pi's authenticated media route, strictly allowlisted to `https://` on `pbs.twimg.com`, `video.twimg.com`, and `abs.twimg.com`. Media URLs are specific to one file and expire after a day or when the Pi sign-in ends. Reopen Bookmarks to refresh them.
- **Self-contained mentions:** Starting a chat attaches the stored post snapshot directly in the message; the session worker expands it into text plus up to four images without making another X API call.

## Verification

From the repository root:

```sh
./scripts/check
```
