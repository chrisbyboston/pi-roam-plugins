# Voice Dictation

Adds a microphone button right down beside the **`+` Attach** button in the Pi Roam composer, backed by a local MLX speech-to-text service on M4 Max.

## Models

- **`qwen3-asr`** (default): `mlx-community/Qwen3-ASR-1.7B-8bit` — uses the empirically verified `"Technical terms: ..."` structured context prompt (TypeWhisper #321) plus session-derived terms and the service's base dictionary. ~300 ms on M4 Max for a 12 s clip.
- **`cohere-transcribe-2`**: `mlx-community/cohere-transcribe-2.0-8bit` — December 2026 #1 open-weight ASR with native `transcript_mode="clean"`. ~170 ms on M4 Max.

Right-click (or Shift+click) the microphone button to switch engines, toggle filler cleanup, or view live M4 Max status and latency.

## Controls

- **Click**: Start recording (live audio-level ring + timer); click again to stop and insert text at the caret.
- **Escape**: Cancel an active recording without inserting.
- **Right-click / Shift+click**: Open engine and status popover.

## Server config

Reads `~/.config/pi/stt.json` (`0600`) on the Pi Roam server (overridable via `PI_STT_URL` / `PI_STT_TOKEN`). The bearer token never leaves the server; browsers call Pi Roam's authenticated `/x/chrisbyboston.dictation/transcribe` route.

## Dictionary

Edit the STT service's `dictionary.json` on M4 Max (`terms` and optional canonical `replacements`). Changes take effect on the next request without restarting the daemon.
