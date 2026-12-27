// Where X is reached, on the server and the sessions' workers. `BOOKMARKS_X_STAND_IN` (an origin) puts one server in the
// place of all of X: the tests' stand-in.

const standIn = (): string | undefined => process.env.BOOKMARKS_X_STAND_IN;

/** X's API. */
export const apiOrigin = (): string => standIn() ?? "https://api.x.com";

/** X's own pages: where a person allows an app to read. */
export const pagesOrigin = (): string => standIn() ?? "https://x.com";

/** The hosts X serves pictures and videos from; nothing else is ever fetched for a page or an agent. */
const MEDIA_HOSTS = new Set(["pbs.twimg.com", "video.twimg.com", "abs.twimg.com"]);

/** Where the picture or video at `address` is fetched; none for an address that is no media of X's. */
export function mediaAt(address: string): string | undefined {
	if (!URL.canParse(address)) return undefined;
	const { protocol, host, username, password, pathname, search } = new URL(address);
	if (protocol !== "https:" || !MEDIA_HOSTS.has(host) || username !== "" || password !== "") return undefined;
	return `${standIn() ?? `https://${host}`}${pathname}${search}`;
}
