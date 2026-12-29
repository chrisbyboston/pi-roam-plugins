# Named Agents

In **Coding → New session**, open the model menu. Type to filter agents and models locally, then press Enter or click a result. Try `opie`, `opus high` or a provider name. A named agent supplies its own model and thinking level. Pick a model instead to choose the thinking level where supported. The model list respects Model Shortlist; an agent can still use a model outside the shortlist. Only agents with an available model and thinking level appear. If the specified provider isn't available, an alternative with the same model ID is identified in the row.

Use the normal Send button. You can switch before sending without losing your draft, attachments, or working folder. The session gets a snapshot of the role before the first message is handed over. Each chat starts fresh with no extra memory. Start another chat to change roles.

Opie uses Claude Opus 5.6 High. With Antigravity enabled the main agent gets `agy_delegate` for whole tasks using the signed-in `agy acp` on the working machine. It requires the CLI on PATH, Work access and enabled coding tools. **Native agy settings apply**: it can execute commands or edit files without asking. The plugin cancels explicit approval requests. Do not use this as a read-only sandbox. The Pi model and the worker have separate usage limits.

Ask: “Use an Antigravity worker to explain this project’s entry point. Don’t edit files. Verify the answer yourself.” Each tool call waits up to ten minutes. Use Stop to interrupt. The tool result includes the ACP session ID, recent activity and answer. A follow-up may reuse a worker in the same session and folder while the Pi worker remains loaded. A restart loses that mapping, not the chat. No scheduled jobs or permanent background agents.

## Bring a Dispatch role

Run the exporter on a trusted Markdown-only definition, pointing `DISPATCH_RUNNER` to the built Dispatch Runner entry point if not installed next to the exporter:

```sh
DISPATCH_RUNNER=/path/to/dispatch/packages/runner/dist/index.js node export-agent.mjs /path/to/agents-app my-agent > /tmp/my-agent.json
```

Select **Manage agents…** in the picker (or **Preferences → Named agents**). Import the JSON once, reviewing inherited instructions before adding it. Antigravity is optional per role and off by default for imports. Removing a role does not change existing chats. The role is copied into the new chat, visible to people with access. This does not install Dispatch extensions, tools, credentials, schedules or environments. Roles with `agent.ts` are not supported. The example comes from `agents/opie/agent.md` and can be exported the same way.
