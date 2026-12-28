# Changelog

## [0.2.1]

- Let Code Mode scripts call `inspect_session` as well as the model. Scripts receive parsed JSON, including `fragment` and `nextOffset` for large responses.
- Added a `failures` view that scans the session record for tool errors and failed nested calls, even when a script recovered or the conversation was compacted.

## [0.2.0]

- Added **+ → Session Inspector** for live troubleshooting in a separate, resumable private chat on desktop and phone. Choose the inspector model independently and jump to the source’s Trace or Prompt.
- Added `inspect_session` alongside the normal Pi tools. It reads the linked session’s runtime, trace, prompt, context, tasks, data and usage on demand and can compare two entries.
- Kept the existing **Evaluate** answer action for one-time reviews.

## [0.1.0]

- Added the Evaluate button under finished answers: it opens a new session, on the model and thinking level picked, that evaluates this one from its stored record, on a prompt you can edit.
