# Session Watchdog

Interrupts one stuck command without stopping the agent, shows when a command has gone quiet, and can give commands a
default timeout.

## In a session

Under the composer, for the agent's `bash` commands (also those its scripts run):

- **Running for 2 min** and **Interrupt**, once a command has run for a minute.
- A warning once it has printed nothing for 10 minutes: **Interrupt command**, **Keep waiting** (the warning comes back
  after another 10 minutes) and **Inspect** (the call in the steps view). Silence alone never stops a command.

Interrupting stops only that command and its processes. The agent keeps the output so far and the results of its other
calls, reads that a person interrupted the command, and goes on in the same run. You can tell it what to do instead: that
goes to it as your own message, in this run only. If the command ended first, nothing is sent and you are told. Whoever may
press Stop in the session may interrupt; the message needs Send.

## Settings

**Session Watchdog** in Pi Roam's Settings holds for every session; one made in a workspace holds for the sessions there.
Only people change it, never agents.

| Setting | Default |
| --- | --- |
| Warn when a command prints nothing for | 10 minutes |
| Stop commands without a timeout after | off |

With the second on, a command the agent gave no timeout ends after that long, as if the agent had asked for it, and the
agent's prompt says so. A timeout the agent gives always wins.

## How it works

- `tracker.ts` turns Durable's live document into the rows people see. It is followed on the session's worker while
  commands run, so silence is measured from the real last output also with no page open.
- `interrupt.ts` aborts the command's task and nothing else. `abortTask` takes any task of the session, so only a running
  command of the conversation asked about is accepted. The interrupt is stored first: the hook that writes the command's
  result then tells it from a Stop.
- `settings-worker.ts` fills in the default timeout before a command runs.

After the plugin itself is reloaded, a running command that had printed something is measured from the reload: Durable
keeps no time of its output.

## Tests

`./scripts/check` in the repository runs them. They use real `bash` processes and a scripted model.
