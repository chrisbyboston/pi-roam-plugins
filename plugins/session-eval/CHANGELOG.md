# Changelog

## [0.3.0]

- Session Inspector traces problems to their root cause without being asked, and says what it confirmed and what it infers. `scripts/eval-inspector` measures it.
- Added the `summary`, `search` and `around` views, `after` and `order` for reading what is new or where something began, and up to 50 entries at once.
- `trace` and `failures` show each call’s arguments; `failures` also shows what the agent said and thought when it made the call.
- Archived subagents can be inspected, and so can the source after it is archived, by an Admin of its place.
- Scripts get whole results instead of fragments. The pages a model reads are all of one reading, so a running session can’t change between them.
- Results no longer drop the model’s reasoning or fields named like headers and passwords. Only image data and providers’ opaque data are left out, marked in place.
- An inspector keeps its name instead of renaming itself.

## [0.2.1]

- Let Code Mode scripts call `inspect_session` as well as the model. Scripts receive parsed JSON, including `fragment` and `nextOffset` for large responses.
- Added a `failures` view that scans the session record for tool errors and failed nested calls, even when a script recovered or the conversation was compacted.

## [0.2.0]

- Added **+ → Session Inspector** for live troubleshooting in a separate, resumable private chat on desktop and phone. Choose the inspector model independently and jump to the source’s Trace or Prompt.
- Added `inspect_session` alongside the normal Pi tools. It reads the linked session’s runtime, trace, prompt, context, tasks, data and usage on demand and can compare two entries.
- Kept the existing **Evaluate** answer action for one-time reviews.

## [0.1.0]

- Added the Evaluate button under finished answers: it opens a new session, on the model and thinking level picked, that evaluates this one from its stored record, on a prompt you can edit.
