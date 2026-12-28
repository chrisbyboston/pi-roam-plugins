// Shared Slack MCP scope list and app manifest builder (safe for both server and browser bundles).

/** All 34 user scopes advertised by `https://mcp.slack.com/.well-known/oauth-authorization-server`. */
export const SLACK_MCP_SCOPES = [
	"canvases:read",
	"canvases:write",
	"channels:history",
	"channels:read",
	"channels:write",
	"chat:write",
	"emoji:read",
	"files:read",
	"files:write",
	"groups:history",
	"groups:read",
	"groups:write",
	"im:history",
	"im:read",
	"im:write",
	"lists:read",
	"lists:write",
	"mpim:history",
	"mpim:read",
	"mpim:write",
	"pins:read",
	"pins:write",
	"reactions:read",
	"reactions:write",
	"search:read.files",
	"search:read.im",
	"search:read.mpim",
	"search:read.private",
	"search:read.public",
	"search:read.users",
	"todos:read",
	"todos:write",
	"users:read",
	"users:read.email",
] as const;

/** Builds a ready-to-paste Slack app manifest with MCP enabled and all 34 user scopes. */
export function slackManifest(redirectUrl: string): string {
	const redirects = [...new Set([redirectUrl, "http://localhost", "http://127.0.0.1"])];
	return JSON.stringify(
		{
			display_information: { name: "Pi Roam Slack MCP" },
			oauth_config: {
				redirect_urls: redirects,
				scopes: { user: [...SLACK_MCP_SCOPES] },
			},
			settings: {
				is_mcp_enabled: true,
				org_deploy_enabled: false,
				socket_mode_enabled: false,
				token_rotation_enabled: false,
			},
		},
		null,
		2,
	);
}
