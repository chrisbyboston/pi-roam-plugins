// The relay's command on the Pi's private socket (`server.sock`), as its callers send and read it.

import { int, lit, map, obj, oneOf, type Static, str, union } from "@earendil-works/pi-roam/v1";

/** The command's name on the socket. */
export const RELAY_COMMAND = "model-relay";

/** A pi-ai provider's id (`anthropic`, `openai-codex`, `google`). */
const ProviderName = str({ max: 100, pattern: "^[a-z0-9]+(-[a-z0-9]+)*$" });

/** What a caller asks: which login there is for a provider, or a request sent with it. */
export const RelayRequest = union([
	obj({ kind: lit("login"), provider: ProviderName }),
	obj({
		kind: lit("send"),
		provider: ProviderName,
		/** The path and query below the provider's own address. */
		path: str({ min: 1, max: 2_000, pattern: "^/" }),
		/** The request's headers, the stand-in key (`standInKey`) where the provider's code puts its key. */
		headers: map(str()),
		/** The request's body, base64. */
		body: str(),
	}),
]);

/** What a caller asks (see `RelayRequest`). */
export type RelayRequest = Static<typeof RelayRequest>;

/** What it answers; never a key or a token. */
export const RelayAnswer = union([
	obj({ kind: lit("none") }),
	obj({ kind: lit("login"), method: oneOf("api_key", "oauth"), working: oneOf("yes", "no") }),
	obj({ kind: lit("sent"), status: int(), headers: map(str()), body: str() }),
	obj({ kind: lit("refused"), why: str() }),
]);

/** What it answers (see `RelayAnswer`). */
export type RelayAnswer = Static<typeof RelayAnswer>;
