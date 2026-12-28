// Worker facet for Slack MCP: exposes read-state tools (`unreads`, `conversation_info`, `mark_read`) under
// `chrisbyboston__slack_mcp` using the nearest Slack account visible to this session (calls run on the server with
// the account's vaulted `xoxp-` token, complementing Slack's hosted MCP server tools in `mcp__slack`).

import { agentTool, arr, bool, defineFacet, invalid, num, obj, opt, str } from "@earendil-works/pi-roam/v1";
import { defineTool, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { AccountKind, ConversationReadStateSchema, UnreadsResultSchema } from "./contract.ts";
import { slackPlugin } from "./plugin.ts";

const namespace = {
	name: "chrisbyboston__slack_mcp",
	description:
		"Slack read-state tools (`unreads`, `conversation_info`, `mark_read`) backed by the session's signed-in Slack user token, filling gaps not exposed by Slack's hosted `mcp__slack` server.",
};

export default defineFacet((_host, self) => {
	thingHarness(self, AccountKind, (things) => {
		const pick = (account?: string) => {
			if (things.length === 0) throw invalid("args", "slack-mcp: no Slack account is available in this session");
			if (account === undefined) return things.at(-1)!;
			const match = things.find((one) => one.thing === account);
			if (match === undefined) throw invalid("args", `slack-mcp: Slack account ${account} is not available here`);
			return match;
		};

		if (things.length === 0) return {};

		const unreadsTool = defineTool({
			name: agentTool(slackPlugin.name, "unreads"),
			namespace,
			description:
				'Scans every Slack conversation the signed-in user belongs to (or the specific `channels` IDs passed) and returns conversations with unread messages after `last_read` (plus DMs reporting `unread_count > 0`). Never-opened channels (`last_read === "0000000000.000000"`) are listed separately.',
			parameters: obj({
				account: opt(str()),
				channels: opt(arr(str({ min: 1, max: 64 }))),
				types: opt(str()),
				excludeArchived: opt(bool()),
				excludeMuted: opt(bool()),
				messagesPerChannel: opt(num()),
			}),
			structuredOutputSchema: UnreadsResultSchema,
			replay: "safe",
			execute: async (
				{ account, channels, types, excludeArchived, excludeMuted, messagesPerChannel },
				_api,
				context,
			) => {
				const held = pick(account);
				const result = await held.ref.unreads!(
					{ channels, types, excludeArchived, excludeMuted, messagesPerChannel },
					context as never,
				);
				return {
					output: [{ type: "text", text: JSON.stringify(result) }],
					structuredOutput: result,
				};
			},
		});

		const infoTool = defineTool({
			name: agentTool(slackPlugin.name, "conversation_info"),
			namespace,
			description:
				"Returns Slack Web API read state (`last_read`, `unread_count`, `unread_count_display`, `isMuted`, `isMember`, `isArchived`) for a single conversation ID.",
			parameters: obj({
				account: opt(str()),
				channel: str({ min: 1, max: 64 }),
			}),
			structuredOutputSchema: ConversationReadStateSchema,
			replay: "safe",
			execute: async ({ account, channel }, _api, context) => {
				const held = pick(account);
				const result = await held.ref.conversationInfo!({ channel }, context as never);
				return {
					output: [{ type: "text", text: JSON.stringify(result) }],
					structuredOutput: result,
				};
			},
		});

		const markReadTool = defineTool({
			name: agentTool(slackPlugin.name, "mark_read"),
			namespace,
			description: "Moves the signed-in user's Slack read cursor (`conversations.mark`) in `channel` to `ts`.",
			parameters: obj({
				account: opt(str()),
				channel: str({ min: 1, max: 64 }),
				ts: str({ min: 1, max: 64 }),
			}),
			structuredOutputSchema: obj({ ok: bool(), channel: str(), ts: str() }),
			replay: "safe",
			execute: async ({ account, channel, ts }, _api, context) => {
				const held = pick(account);
				await held.ref.markRead!({ channel, ts }, context as never);
				const result = { ok: true, channel, ts };
				return {
					output: [{ type: "text", text: JSON.stringify(result) }],
					structuredOutput: result,
				};
			},
		});

		return { ownNamespace: namespace.name, tools: [unreadsTool, infoTool, markReadTool] };
	});
});
