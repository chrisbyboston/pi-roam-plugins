# Changelog

## [0.1.0]

- Initial release: composer microphone button positioned beside `+` Attach (`order: -1` in `Composer.Controls`).
- Authenticated server proxy routes (`/x/chrisbyboston.dictation/status` and `/x/chrisbyboston.dictation/transcribe`) with session-name context term extraction.
- Support for M4 Max MLX STT (`qwen3-asr` with `"Technical terms: ..."` biasing and `cohere-transcribe-2` with native clean mode), live level meter, Escape-to-cancel, and right-click settings popover.
