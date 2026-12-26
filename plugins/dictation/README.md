# Voice Dictation

A microphone beside **+** in every composer. Press it, speak, press it again: what you said is typed where the caret is. The recording goes to a speech-to-text service of your own, such as a model running on a Mac at home, and nowhere else.

## Dictating

- **Press** to record, and again to insert the text. The ring around the microphone follows your voice.
- **Escape** forgets the recording, also while it is being turned into text.
- **Right-click**, or Shift and a press, opens your options: the speech model, whether to leave out *um* and *uh*, and how the service is. They are yours alone and follow you to every browser you sign in on.

The browser asks for the microphone once. It gives it only to pages opened over HTTPS or on this machine.

## Setting up the service

In Settings, open **Things → Voice dictation**. An admin of the Pi sets:

- **Address** and **Token** of the service. The token goes into Pi's vault. Pages and agents never see it: they send recordings to Pi, which asks the service.
- **Language**, a code such as `en`.
- **Words to expect**: up to 50 names and terms it should spell right. The names of the chat and of the project it is in are added by themselves, if you may read them.

The line below the fields says whether the service answers and takes the token.

Version 0.1 kept these in `~/.config/pi/stt.json`. They are taken over when 0.2 first starts; delete the file afterwards, as it holds the token in plain text. `PI_STT_URL` and `PI_STT_TOKEN` are no longer read.

## What the service must answer

`POST /v1/audio/transcriptions`, with the recording as its body (WebM or Ogg with Opus, or MP4, up to 25 MiB) and these headers:

| Header | Value |
| --- | --- |
| `Authorization` | `Bearer <token>` |
| `Content-Type` | The recording's type |
| `X-STT-Model` | `qwen3-asr` or `cohere-transcribe-2` |
| `X-STT-Language` | The language's code |
| `X-STT-Clean` | `true` to leave out *um* and *uh* |
| `X-STT-Terms` | The words to expect: a JSON list, URL-encoded |

It answers `{ "text", "engine", "inferenceMs", "termsApplied" }`, with `"skipped"` when there was nothing to hear. An error is `{ "error" }`, with 401 for a wrong token and 429 while it is busy.

`GET /health` answers `{ "status": "ready", "engine", "dictionaryCount" }`, or 401 for a wrong token.

Two models were tried on an M4 Max: Qwen3-ASR 1.7B, the default, takes the words to expect and spells technical terms better (about 0.3 s for 8 s of speech); Cohere Transcribe 2 is faster (about 0.2 s) and takes none.

## Verification

```sh
./scripts/check
```
