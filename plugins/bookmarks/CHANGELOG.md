# Changelog

## [0.2.0] - 2026-12-28

- Show posts in other languages in yours, as X does: “Translated from Japanese”, with **Show original**. Quoted and answered posts, articles and polls too. A small model of a provider signed in to Pi translates each post once, when it is first seen. X’s API gives no translations.

## [0.1.3] - 2026-12-27

- Show the latest save first even when an earlier bookmark is unavailable. Refresh returns to the top. Label publication dates separately from save order.

## [0.1.2] - 2026-12-27

- Fix missing avatars, images, video posters and playback. Give each media element a Pi URL for that file and sign-in, and check Bookmarks access on every request.

## [0.1.1] - 2026-12-27

- Add an admin-only Bookmarks tile to Home without displacing Learn or another app beside Coding. Opening Home does not sync with X.

## [0.1.0] - 2026-12-27

- Official X API v2 bookmarks feed (`GET /2/users/:id/bookmarks`) using OAuth 2.0 Authorization Code with PKCE and rotating refresh tokens stored in Pi's vault.
- Low-cost `max_results=1` no-expansion head probe for automatic refreshes, growing catch-up pages (`5 → 20 → 100`), bounded cursor resets, and preservation of older cached bookmarks when X omits `meta.next_token`.
- On-demand X Article body hydration when `note_tweet` and `article` are requested together, plus 3-tier field/expansion fallback (`tweet.fields` full, `tweet.fields` core, `post.fields`).
- Private admin-only `Bookmarks` library and authenticated media proxy for photos, GIFs, and MP4 `Range` streaming.
