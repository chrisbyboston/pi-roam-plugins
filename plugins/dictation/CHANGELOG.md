# Changelog

## [0.2.1]

- Leaving the page while it dictates or asks for the service no longer shows in Pi's log as a failure of the plugin.

## [0.2.0]

- The speech service is set up in Pi Roam's Settings, its token kept in Pi's vault, instead of in `~/.config/pi/stt.json`. The file is taken over once; delete it afterwards. `PI_STT_URL` and `PI_STT_TOKEN` are no longer read.
- The model and *Leave out um and uh* are yours in every browser, not one browser's.
- The microphone stands right after **+** (and chat mode's switch), in the order the keyboard reaches them.
- What went wrong is said beside the microphone: no service, no answer, a refused token, a busy service, no permission.
- Escape also forgets a recording that is being turned into text. A second press while the browser asks for permission no longer starts a second recording, and leaving the chat then no longer leaves the microphone on.

## [0.1.0]

- A microphone in the composer, on a speech-to-text service of your own, with the names of the chat as words to expect.
