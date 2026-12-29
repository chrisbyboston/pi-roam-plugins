# Named Agents

In **Coding → New session**, choose your project, then **New chat with Opie** below the composer. Check the default folder and model and press **Start with Opie** before typing. This opens a normal new session, not a fork. It inherits the place’s defaults, not unsent text or one-off folder picks in the original composer. The profile is saved with this session. No prior chats or additional memory are loaded.

Opie uses Claude Opus 5.6 High. With Antigravity enabled the main agent gets `agy_delegate` for whole tasks using the signed-in `agy acp` on the working machine. It requires the CLI on PATH, Work access and enabled coding tools. **Native agy settings apply**: it can execute commands or edit files without asking. The plugin cancels explicit approval requests. Do not use this as a read-only sandbox. The Pi model and the worker have separate usage limits.

Ask: “Use an Antigravity worker to explain this project’s entry point. Don’t edit files. Verify the answer yourself.” Each tool call waits up to ten minutes. Use Stop to interrupt. The tool result includes the ACP session ID, recent activity and answer. A follow-up may reuse a worker in the same session and folder while the Pi worker remains loaded. A restart loses that mapping, not the chat. No scheduled jobs or permanent background agents.

## Bring a Dispatch role

Run the exporter on a trusted Markdown-only definition, pointing `DISPATCH_RUNNER` to the built Dispatch Runner entry point if not installed next to the exporter:

```sh
DISPATCH_RUNNER=/path/to/dispatch/packages/runner/dist/index.js node export-agent.mjs /path/to/agents-app my-agent > /tmp/my-agent.json
```

Review the JSON including inherited instructions before choosing **Use another Dispatch role**. The role is copied into the new chat, visible to people with access. This does not install Dispatch extensions, tools, credentials, schedules or environments. Roles with `agent.ts` are not supported. The example comes from `agents/opie/agent.md` and can be exported the same way.
