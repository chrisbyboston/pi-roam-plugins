// Bookmarks on a real Pi Roam server, with a stand-in for X: OAuth PKCE (confidential & public), head-probe cost
// savings, Dec 2026 short-page protection, bounded cursor recovery, article hydration, access control, and media proxy.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { BACKGROUND_CONTEXT, type PersonId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { person, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { makeChat, ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { AccountKindV1 } from "../contract.ts";
import { mediaPath } from "../media.ts";
import { resetFieldProbe } from "../x-client.ts";
import { accountOf, keptIds, signIn, withAccount, withStore } from "./signed-in.ts";
import { CLIENT, ME, PUBLIC_CLIENT, type StandInX, saved, standInX, VIDEO } from "./stand-in-x.ts";

const ctx = BACKGROUND_CONTEXT;

let x: StandInX;
let server: TestServer;
let owner: PersonId;

before(async () => {
	x = await standInX();
	process.env.BOOKMARKS_X_STAND_IN = x.origin;
});
after(async () => {
	await x?.close();
	delete process.env.BOOKMARKS_X_STAND_IN;
});

async function withPi(use: () => Promise<void>) {
	server = await testServer({ plugins: plugins("answer-actions", "fork-chat", "bookmarks") }, ctx);
	try {
		owner = await ownerOf(server);
		await use();
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(ctx);
	}
}

beforeEach(() => {
	resetFieldProbe();
	Object.assign(x, {
		saved: [],
		unavailable: [],
		failing: undefined,
		names: "tweet",
		rejectNestedMediaExpansion: false,
		dropNextToken: false,
		dropArticleBodyWithNoteTweet: false,
		clientMode: "confidential",
		rejectAllCursors: false,
		revoked: false,
		allows: true,
		renewals: 0,
	});
	x.asked.length = 0;
	x.media.length = 0;
	x.forgotten.clear();
});

const many = (count: number, from = 0) =>
	Array.from({ length: count }, (_, at) => saved(String(9000 - from - at), `Post ${from + at}`));
const ids = () => x.saved.map((one) => String(one.tweet.id));
const reads = () => x.asked.filter((asked) => asked.includes("/bookmarks"));
const refresh = async (now = true) => {
	const thing = await accountOf(server);
	await withStore(server, (store, root) => store.refresh({ thing, now }, root));
};
const older = async () => {
	const thing = await accountOf(server);
	await withStore(server, (store, root) => store.readOlder({ thing }, root));
};
const problem = () => withStore(server, async (store) => store.problem.value);
const connection = () => withStore(server, async (store) => store.connection.value);

test("e2e: signed in, initial load fetches 50, older loads 100 at a time, and small increments grow 5 -> 20 -> 100", async () => {
	await withPi(async () => {
		x.saved = many(230);
		const page = await signIn(server);
		assert.match(page, /Pi/);
		assert.deepEqual(await connection(), { kind: "signedIn", username: ME.username });
		assert.deepEqual(await keptIds(server, owner), ids().slice(0, 50));
		assert.match(reads()[0]!, /max_results=50/);

		await older();
		assert.deepEqual(await keptIds(server, owner), ids().slice(0, 150));
		await older();
		assert.deepEqual(await keptIds(server, owner), ids());
		assert.equal(await withStore(server, async (store) => store.older.value), false);
		assert.equal(reads().length, 3);

		// Bookmarked since: 1 new + 1 unbookmarked + 1 temporarily unavailable + 1 re-bookmarked from deep down.
		const [first, second, third, ...rest] = x.saved;
		const deep = rest.splice(150, 1);
		x.unavailable = [String(third!.tweet.id)];
		x.saved = [...deep, saved("9500", "New"), first!, ...rest];
		await refresh(true);
		assert.equal(reads().length, 4, "2 new items catch up in a single 5-item look");
		assert.match(reads()[3]!, /max_results=5/);
		const want = ids();
		want.splice(3, 0, String(third!.tweet.id));
		assert.deepEqual(await keptIds(server, owner), want);
		assert.ok(!want.includes(String(second!.tweet.id)));
		const gone = await withStore(server, (store, root) => store.post({ id: String(second!.tweet.id) }, root));
		assert.equal(gone?.text[0]?.text, "Post 1", "a chat about it still has it");

		// A look stands for a minute.
		await refresh(false);
		assert.equal(reads().length, 4);
	});
});

test("e2e: automatic wake refresh uses a zero-expansion max_results=1 head probe and stops when unchanged", async () => {
	await withPi(async () => {
		x.saved = many(60);
		await signIn(server);
		assert.equal(reads().length, 1);

		const realNow = Date.now;
		try {
			// Advance past FRESH_MS (60s) so an automatic wake (`now: false`) checks X.
			Date.now = () => realNow() + 120_000;
			await refresh(false);
			assert.equal(reads().length, 2, "one head probe");
			assert.match(reads()[1]!, /max_results=1$/);
			assert.ok(!reads()[1]!.includes("expansions="), "head probe requests zero expansions");

			// Now add 1 new bookmark and advance clock again: probe detects change, then fetches a single 5-item page.
			x.saved = [saved("9999", "Brand new"), ...x.saved];
			Date.now = () => realNow() + 240_000;
			await refresh(false);
			assert.equal(reads().length, 4, "probe + 5-item catch-up");
			assert.match(reads()[2]!, /max_results=1$/);
			assert.match(reads()[3]!, /max_results=5/);
			assert.equal((await keptIds(server, owner))[0], "9999");
		} finally {
			Date.now = realNow;
		}
	});
});

test("e2e: X omitting next_token prematurely (Dec 2026 short-page bug) never wipes older cached bookmarks, even with a deep re-bookmark", async () => {
	await withPi(async () => {
		x.saved = many(160);
		await signIn(server);
		await older();
		const before = await keptIds(server, owner);
		assert.equal(before.length, 150);

		// X hits its short-page bug with 4 new bookmarks plus deep post #140 re-bookmarked to the top, and NO next_token.
		const deep = x.saved.splice(140, 1)[0]!;
		x.saved = [
			saved("9901", "Fresh 1"),
			saved("9902", "Fresh 2"),
			saved("9903", "Fresh 3"),
			saved("9904", "Fresh 4"),
			deep,
			...x.saved,
		];
		x.dropNextToken = true;
		await refresh(true);
		const after = await keptIds(server, owner);
		assert.equal(after.length, 154, "all 150 previously cached bookmarks survive plus 4 new ones");
		assert.deepEqual(after.slice(0, 5), ["9901", "9902", "9903", "9904", String(deep.tweet.id)]);
		assert.equal(after[5], before[0]);
		assert.equal(await withStore(server, async (store) => store.older.value), true, "Load older stays enabled");
	});
});

test("e2e: changing the OAuth app invalidates any outstanding sign-in attempt", async () => {
	await withPi(async () => {
		x.saved = many(3);
		const thing = await accountOf(server);
		const oldUrl = await withStore(server, async (store, root) => {
			await store.setApp({ thing, ...CLIENT }, root);
			const { url } = await store.signIn({ thing, origin: `http://127.0.0.1:${server.port}` }, root);
			assert.equal(store.connection.value.kind, "signingIn");
			// Switch to another app before the old sign-in returns.
			await store.setApp({ thing, clientId: PUBLIC_CLIENT.clientId }, root);
			assert.equal(store.connection.value.kind, "signedOut");
			return url;
		});
		// Completing the invalidated OAuth callback must not sign in under the new app.
		const res = await fetch(oldUrl);
		assert.equal(res.status, 400);
		assert.deepEqual(await connection(), { kind: "signedOut" });
		assert.equal(reads().length, 0);
	});
});

test("e2e: cursor recovery from the top places newly saved bookmarks first, not at the bottom", async () => {
	await withPi(async () => {
		x.saved = many(160);
		await signIn(server);
		assert.equal((await keptIds(server, owner)).length, 50);

		// A new bookmark arrives on X and the stored cursor expires past CURSOR_TTL_MS (30 min).
		x.saved = [saved("9999", "Brand new"), ...x.saved];
		const realNow = Date.now;
		try {
			Date.now = () => realNow() + 45 * 60_000;
			await older();
		} finally {
			Date.now = realNow;
		}
		const after = await keptIds(server, owner);
		assert.equal(after[0], "9999", "newly saved bookmark lands at position 0, not after position 50");
		assert.deepEqual(after, ids().slice(0, 100));
	});
});

test("e2e: initially truncated response reopens backfill once X resumes normal pagination on refresh", async () => {
	await withPi(async () => {
		x.saved = many(160);
		x.dropNextToken = true;
		await signIn(server);
		assert.equal((await keptIds(server, owner)).length, 50);
		assert.equal(await withStore(server, async (store) => store.older.value), false);

		// X stops dropping next_token; a refresh reopens Load older so the remaining 110 bookmarks load cleanly.
		x.dropNextToken = false;
		await refresh(true);
		assert.equal(await withStore(server, async (store) => store.older.value), true, "backfill reopened");
		await older();
		await older();
		assert.deepEqual(await keptIds(server, owner), ids());
		assert.equal(await withStore(server, async (store) => store.older.value), false);
	});
});

test("e2e: three deep re-bookmarked posts in a refresh never wipe the 140 cached bookmarks above them", async () => {
	await withPi(async () => {
		x.saved = many(160);
		await signIn(server);
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);

		const deep = x.saved.splice(140, 3);
		x.saved = [saved("9901", "New 1"), saved("9902", "New 2"), ...deep, ...x.saved];
		await refresh(true);
		const after = await keptIds(server, owner);
		assert.equal(after.length, 152, "all 150 cached bookmarks survive plus 2 new ones");
		assert.deepEqual(after.slice(0, 5), ["9901", "9902", ...deep.map((one) => String(one.tweet.id))]);
	});
});

test("e2e: cursor recovery preserves exact order when new bookmarks span multiple pages", async () => {
	await withPi(async () => {
		x.saved = many(100, 200);
		await signIn(server);
		assert.equal((await keptIds(server, owner)).length, 50);

		// 120 brand-new saves arrive above the 50 cached bookmarks, and the stored cursor expires.
		x.saved = [...many(120, 0), ...x.saved];
		const realNow = Date.now;
		try {
			Date.now = () => realNow() + 45 * 60_000;
			await older();
		} finally {
			Date.now = realNow;
		}
		const after = await keptIds(server, owner);
		assert.deepEqual(
			after,
			ids().slice(0, 200),
			"all 120 new saves stay above the 50 cached posts, followed by older posts",
		);
	});
});

test("e2e: re-bookmarking the last 3 of 150 cached posts never wipes the 147 above them", async () => {
	await withPi(async () => {
		x.saved = many(160);
		await signIn(server);
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);

		const tail = x.saved.splice(147, 3);
		x.saved = [saved("9901", "New 1"), saved("9902", "New 2"), ...tail, ...x.saved];
		await refresh(true);
		const after = await keptIds(server, owner);
		assert.equal(after.length, 152, "all 150 cached bookmarks survive plus 2 new ones");
		assert.deepEqual(after.slice(0, 5), ["9901", "9902", ...tail.map((one) => String(one.tweet.id))]);
	});
});

test("e2e: 100 cached of 220 with expired cursor and truncated 100-item recovery still reopens once X recovers", async () => {
	await withPi(async () => {
		x.saved = many(170, 50);
		await signIn(server);
		assert.equal((await keptIds(server, owner)).length, 50);
		// Add 50 new saves in batches so the cache holds exactly 100 of 220 while backfill remains "open".
		for (const [start, count] of [
			[35, 15],
			[20, 15],
			[0, 20],
		] as const) {
			x.saved = [
				...Array.from({ length: count }, (_, i) => saved(String(9950 - start - i), `Extra ${start + i}`)),
				...x.saved,
			];
			await refresh(true);
		}
		assert.equal((await keptIds(server, owner)).length, 100);

		// Expire cursor while X truncates the first 100-item recovery page (zero new posts, but NOT a confirmation walk).
		x.dropNextToken = true;
		const realNow = Date.now;
		try {
			Date.now = () => realNow() + 45 * 60_000;
			await older();
		} finally {
			Date.now = realNow;
		}
		assert.equal((await keptIds(server, owner)).length, 100);

		// Pagination resumes: refresh moves suspect -> confirming and recovers the remaining 120 bookmarks.
		x.dropNextToken = false;
		await refresh(true);
		assert.equal(await withStore(server, async (store) => store.older.value), true);
		await older();
		await older();
		assert.deepEqual(await keptIds(server, owner), ids());
	});
});

test("e2e: re-bookmarking the 150th post after arming confirmation, or seeing 1 new post in 70/150, stays suspect", async () => {
	await withPi(async () => {
		const full = many(220);
		x.saved = full;
		await signIn(server);
		x.dropNextToken = true;
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);

		// Arm confirmation first, THEN move the cached 150th post to the top before a truncated 100-item confirmation.
		x.dropNextToken = false;
		await refresh(true);
		assert.equal(await withStore(server, async (store) => store.older.value), true);
		const tailPost = full[149]!;
		x.saved = [tailPost, ...full.slice(0, 149), ...full.slice(150)];
		x.dropNextToken = true;
		await older();
		assert.equal(await withStore(server, async (store) => store.older.value), false);

		// Next confirmation returns only 70 posts including 1 new save: must still stay suspect, not done.
		x.dropNextToken = false;
		await refresh(true);
		assert.equal(
			await withStore(server, async (store) => store.older.value),
			true,
			"re-bookmarked tail stayed suspect",
		);
		x.saved = [saved("9998", "One new during short confirmation"), ...full.slice(0, 69)];
		await older();

		// X heals completely: refresh reopens backfill and recovers all remaining older bookmarks.
		x.saved = [saved("9998", "One new during short confirmation"), ...full];
		await refresh(true);
		assert.equal(
			await withStore(server, async (store) => store.older.value),
			true,
			"short confirmation with new post stayed suspect",
		);
		await older();
		await older();
		assert.equal((await keptIds(server, owner)).length, 221);
	});
});

test("e2e: 150 cached with genuine unbookmark at #120 confirms done once and never repeatedly reopens", async () => {
	await withPi(async () => {
		x.saved = many(150);
		await signIn(server);
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);

		// User genuinely unbooks #120 (beyond the first page): X now returns 149 bookmarks through the original tail.
		x.saved.splice(120, 1);
		await refresh(true);
		assert.equal(await withStore(server, async (store) => store.older.value), true, "confirmation armed");
		await older();
		assert.equal(await withStore(server, async (store) => store.older.value), false, "ordered tail confirms done");

		// Subsequent refreshes never reopen backfill again.
		const callsAfterConfirm = reads().length;
		await refresh(true);
		await older();
		await refresh(true);
		await older();
		assert.equal(reads().length, callsAfterConfirm + 2);
		assert.equal(await withStore(server, async (store) => store.older.value), false);
	});
});

test("e2e: confirmation walk truncated to 70 of 150 cached posts stays suspect and recovers once X heals", async () => {
	await withPi(async () => {
		const full = many(220);
		x.saved = full;
		await signIn(server);
		x.dropNextToken = true;
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);

		// Refresh moves suspect -> confirming; then confirmation returns only 70 posts with no next_token or errors.
		x.dropNextToken = false;
		await refresh(true);
		assert.equal(await withStore(server, async (store) => store.older.value), true);
		x.saved = full.slice(0, 70);
		await older();
		assert.equal(await withStore(server, async (store) => store.older.value), false);

		// X restores full list: refresh reopens backfill and recovers all 220 bookmarks.
		x.saved = full;
		await refresh(true);
		assert.equal(
			await withStore(server, async (store) => store.older.value),
			true,
			"70/150 confirmation stayed suspect",
		);
		await older();
		await older();
		assert.deepEqual(await keptIds(server, owner), ids());
	});
});

test("e2e: 150 cached with one unavailable item confirms done once after reaching tail and never reopens", async () => {
	await withPi(async () => {
		x.saved = many(150);
		await signIn(server);
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);

		// Mark item #50 unavailable while X serves the remaining 149 bookmarks through the original tail.
		const gone = x.saved.splice(50, 1)[0]!;
		x.unavailable = [String(gone.tweet.id)];
		await refresh(true);
		assert.equal(await withStore(server, async (store) => store.older.value), true, "confirmation armed");
		await older();
		assert.equal(await withStore(server, async (store) => store.older.value), false, "tail coverage confirms done");

		// Subsequent refreshes never reopen backfill again.
		const callsAfterConfirm = reads().length;
		await refresh(true);
		await older();
		assert.equal(reads().length, callsAfterConfirm + 1);
		assert.equal(await withStore(server, async (store) => store.older.value), false);
	});
});

test("e2e: confirmation walk truncated short of the prior cached extent stays suspect and recovers once X heals", async () => {
	await withPi(async () => {
		x.saved = many(220);
		await signIn(server);
		// Truncate backfill on page 2 at 150 -> enters `suspect`.
		x.dropNextToken = true;
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);
		assert.equal(await withStore(server, async (store) => store.older.value), false);

		// Pagination resumes for refresh (moves `suspect` -> `confirming`), then drops again on page 1 (100 of 150).
		x.dropNextToken = false;
		await refresh(true);
		assert.equal(await withStore(server, async (store) => store.older.value), true);
		x.dropNextToken = true;
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);
		assert.equal(await withStore(server, async (store) => store.older.value), false);

		// X recovers for real: refresh reopens backfill and recovers all 220 bookmarks.
		x.dropNextToken = false;
		await refresh(true);
		assert.equal(
			await withStore(server, async (store) => store.older.value),
			true,
			"short confirmation stayed suspect",
		);
		await older();
		await older();
		assert.deepEqual(await keptIds(server, owner), ids());
		assert.equal(await withStore(server, async (store) => store.older.value), false);
	});
});

test("e2e: 801 locally retained bookmarks against an 800-bookmark X API window run confirmation once and never reopen", async () => {
	await withPi(async () => {
		// Start with 750 bookmarks (50 initial + 7x100 = 750), then add 50 to reach 800 where the final page is a full 100.
		x.saved = many(750, 50);
		await signIn(server);
		for (let i = 0; i < 7; i += 1) await older();
		assert.equal((await keptIds(server, owner)).length, 750);
		// Add 50 new bookmarks so X now holds 800 total (8x100 full pages) and cache reaches 800.
		for (const [start, count] of [
			[35, 15],
			[20, 15],
			[0, 20],
		] as const) {
			x.saved = [
				...Array.from({ length: count }, (_, i) => saved(String(9950 - start - i), `Win ${start + i}`)),
				...x.saved,
			];
			await refresh(true);
		}
		assert.equal((await keptIds(server, owner)).length, 800);
		// Refresh + one extra save slides #800 out of X's 800-item API window -> 801 locally retained vs 800 on X.
		x.saved = [saved("9999", "801st save"), ...x.saved.slice(0, 799)];
		await refresh(true);
		assert.equal((await keptIds(server, owner)).length, 801);
		// The suspicious 100-item terminal page triggered confirmation (`older === true`): assert it actually runs!
		assert.equal(await withStore(server, async (store) => store.older.value), true, "confirmation walk is armed");
		await older();
		assert.equal(
			await withStore(server, async (store) => store.older.value),
			false,
			"800-item window confirmed done",
		);

		// Subsequent refreshes never reopen backfill again.
		const callsAfterConfirm = reads().length;
		await refresh(true);
		await older();
		await refresh(true);
		await older();
		assert.equal(reads().length, callsAfterConfirm + 2, "only the two 5-item refreshes ran");
		assert.equal(await withStore(server, async (store) => store.older.value), false);
	});
});

test("e2e: rejected cursor followed by a truncated first recovery page still reopens backfill once X recovers", async () => {
	await withPi(async () => {
		x.saved = many(220);
		await signIn(server);
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);

		// Expire the stored cursor and truncate the restarted first page (100 of 150 cached, zero new posts).
		x.dropNextToken = true;
		const realNow = Date.now;
		try {
			Date.now = () => realNow() + 45 * 60_000;
			await older();
		} finally {
			Date.now = realNow;
		}
		assert.equal((await keptIds(server, owner)).length, 150);

		// Pagination resumes: refresh reopens Load older and recovers the remaining 70 bookmarks.
		x.dropNextToken = false;
		await refresh(true);
		assert.equal(await withStore(server, async (store) => store.older.value), true);
		await older();
		await older();
		assert.deepEqual(await keptIds(server, owner), ids());
	});
});

test("e2e: automatic wake refresh retries a newly discovered incremental gap once and bridges it", async () => {
	await withPi(async () => {
		x.saved = many(40, 100);
		await signIn(server);
		assert.equal((await keptIds(server, owner)).length, 40);

		// 12 new saves arrive while X truncates after 5 items.
		x.saved = [...many(12, 0), ...x.saved];
		x.dropNextToken = true;
		await refresh(true);
		assert.equal((await keptIds(server, owner)).length, 45);

		// Pagination resumes; the next automatic wake (`now: false`) bridges the remaining 7 saves without manual click.
		x.dropNextToken = false;
		const realNow = Date.now;
		try {
			Date.now = () => realNow() + 120_000;
			await refresh(false);
		} finally {
			Date.now = realNow;
		}
		assert.deepEqual(await keptIds(server, owner), ids());
		assert.equal((await keptIds(server, owner)).length, 52);
	});
});

test("e2e: incremental truncation leaves a gap that the next refresh bridges automatically", async () => {
	await withPi(async () => {
		x.saved = many(220, 100);
		await signIn(server);
		await older();
		await older();
		assert.equal((await keptIds(server, owner)).length, 220);

		// 12 new saves arrive while X drops next_token: first refresh only sees 5.
		x.saved = [...many(12, 0), ...x.saved];
		x.dropNextToken = true;
		await refresh(true);
		assert.equal((await keptIds(server, owner)).length, 225);

		// Once X resumes pagination, the next refresh bridges the remaining 7 new saves cleanly.
		x.dropNextToken = false;
		await refresh(true);
		assert.deepEqual(await keptIds(server, owner), ids());
		assert.equal((await keptIds(server, owner)).length, 232);
	});
});

test("e2e: exact 150-bookmark complete backfill confirms end at most once and never repeatedly reopens", async () => {
	await withPi(async () => {
		x.saved = many(150);
		await signIn(server);
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);
		assert.equal(await withStore(server, async (store) => store.older.value), false);

		// First manual refresh on an ambiguous exact-100 boundary allows one confirmation check.
		await refresh(true);
		if (await withStore(server, async (store) => store.older.value)) await older();
		assert.equal(await withStore(server, async (store) => store.older.value), false);

		// Subsequent refreshes never reopen backfill again.
		await refresh(true);
		assert.equal(
			await withStore(server, async (store) => store.older.value),
			false,
			"confirmed completion stays closed",
		);
		const callsAfterRefresh = reads().length;
		await older();
		assert.equal(reads().length, callsAfterRefresh, "zero redundant backfill calls after confirmation");
	});
});

test("e2e: backfill truncation on page 2 (150 of 220) reopens and recovers all 220 once pagination resumes", async () => {
	await withPi(async () => {
		x.saved = many(220);
		await signIn(server);
		x.dropNextToken = true;
		await older();
		assert.equal((await keptIds(server, owner)).length, 150);

		x.dropNextToken = false;
		await refresh(true);
		assert.equal(await withStore(server, async (store) => store.older.value), true, "truncated backfill reopens");
		await older();
		assert.equal((await keptIds(server, owner)).length, 200);
		await older();
		assert.deepEqual(await keptIds(server, owner), ids());
		assert.equal(await withStore(server, async (store) => store.older.value), false);
	});
});

test("e2e: unreachable gap past X's 800-bookmark window clears after one bounded pass so automatic wakes stay 1-item probes", async () => {
	await withPi(async () => {
		x.saved = many(50, 2000);
		await signIn(server);

		// Over 1,000 new bookmarks push the entire old cache past X's API window.
		x.saved = many(1050, 0);
		await refresh(true);
		const callsAfterBoundedPass = reads().length;

		const realNow = Date.now;
		try {
			Date.now = () => realNow() + 120_000;
			await refresh(false);
			assert.equal(reads().length, callsAfterBoundedPass + 1, "automatic wake uses single head probe");
			assert.match(reads().at(-1)!, /max_results=1$/);
		} finally {
			Date.now = realNow;
		}
	});
});

test("e2e: re-bookmarking the previous top inside a truncated refresh still bridges the remaining unseen gap", async () => {
	await withPi(async () => {
		x.saved = many(100, 100);
		await signIn(server);
		await older();
		assert.equal((await keptIds(server, owner)).length, 100);

		// Move previous top (old-0) to position 2 among 12 new saves while X truncates after 5 items.
		const oldTop = x.saved.splice(0, 1)[0]!;
		const fresh = many(12, 0);
		x.saved = [fresh[0]!, oldTop, ...fresh.slice(1), ...x.saved];
		x.dropNextToken = true;
		await refresh(true);
		assert.equal((await keptIds(server, owner)).length, 104);

		// Once X resumes pagination, the next refresh bridges to old-1 and recovers all 112 bookmarks.
		x.dropNextToken = false;
		await refresh(true);
		assert.deepEqual(await keptIds(server, owner), ids());
		assert.equal((await keptIds(server, owner)).length, 112);
	});
});

test("e2e: incremental refresh after a complete sync keeps older=false and triggers no redundant backfill", async () => {
	await withPi(async () => {
		x.saved = many(220);
		await signIn(server);
		await older();
		await older();
		assert.equal((await keptIds(server, owner)).length, 220);
		assert.equal(await withStore(server, async (store) => store.older.value), false);

		// Manual refresh returns 5 items + next_token, overlapping the complete cache.
		await refresh(true);
		assert.equal(await withStore(server, async (store) => store.older.value), false, "complete sync stays complete");
		const callsAfterRefresh = reads().length;
		await older();
		assert.equal(reads().length, callsAfterRefresh, "readOlder makes zero redundant requests");
	});
});

test("e2e: more bookmarked than one small look shows grows 5 -> 20 -> 100 and leaves no gap", async () => {
	await withPi(async () => {
		x.saved = many(60, 100);
		await signIn(server);
		x.saved = [...many(100), ...x.saved];
		await refresh(true);
		assert.deepEqual(await keptIds(server, owner), ids().slice(0, 150));
		assert.match(reads()[1]!, /max_results=5/);
		assert.match(reads()[2]!, /max_results=20/);
		assert.match(reads()[3]!, /max_results=100/);
	});
});

test("e2e: 3-tier field fallback, stale/forgotten cursor recovery, and bounded termination on broken cursors", async () => {
	await withPi(async () => {
		// Tier 1 fallback: X rejects nested referenced_tweets.id.attachments.media_keys expansion.
		x.rejectNestedMediaExpansion = true;
		x.saved = many(180);
		await signIn(server);
		assert.deepEqual(await keptIds(server, owner), ids().slice(0, 50));

		// Tier 2 fallback: X uses OpenAPI post.fields names.
		resetFieldProbe();
		x.rejectNestedMediaExpansion = false;
		x.names = "post";
		// Expire the stored cursor token once: further() restarts from top cleanly and reaches older bookmarks.
		const storedCursor = await withStore(server, async () => undefined).then(() => `g2-after-${ids()[49]}`);
		x.forgotten.add(storedCursor);
		await older();
		assert.equal(await problem(), null);
		assert.deepEqual(await keptIds(server, owner), ids().slice(0, 150));

		// If X rejects EVERY cursor (even freshly minted ones), further() must fail cleanly once instead of looping forever.
		x.rejectAllCursors = true;
		const beforeCalls = reads().length;
		await older();
		assert.equal((await problem())?.kind, "other");
		assert.ok(reads().length - beforeCalls <= 4, `bounded recovery calls, got ${reads().length - beforeCalls}`);
	});
});

test("e2e: X Article missing plain_text alongside note_tweet is hydrated via single-post tweet.fields=article fallback", async () => {
	await withPi(async () => {
		x.dropArticleBodyWithNoteTweet = true;
		x.saved = [
			saved(
				"8801",
				"https://t.co/art",
				{ article: { title: "Long Form", preview_text: "Short preview", plain_text: "Full article body text" } },
				{},
				"Full article body text",
			),
			saved("8802", "Ordinary post"),
		];
		await signIn(server);
		const post = await withStore(server, (store, root) => store.post({ id: "8801" }, root));
		assert.equal(post?.article?.title, "Long Form");
		assert.equal(post?.article?.text, "Full article body text");
		const singleLookups = x.asked.filter((req) => req.includes("/2/tweets/"));
		assert.equal(singleLookups.length, 1, "hydrates only the Article post, not ordinary posts");
		assert.match(singleLookups[0]!, /\/2\/tweets\/8801\?tweet\.fields=article$/);
	});
});

test("e2e: public OAuth 2.0 PKCE client (no secret) works, and switching clientId clears old secret and grant", async () => {
	await withPi(async () => {
		x.saved = many(3);
		await signIn(server, CLIENT);
		assert.equal(await withStore(server, async (store) => store.hasSecret.value), true);

		// Switch to a public Native App without passing a secret: old secret and grant must both clear.
		x.clientMode = "public";
		const thing = await accountOf(server);
		await withStore(server, (store, root) => store.setApp({ thing, clientId: PUBLIC_CLIENT.clientId }, root));
		assert.equal(await withStore(server, async (store) => store.hasSecret.value), false);
		assert.deepEqual(await connection(), { kind: "signedOut" });

		await signIn(server, { clientId: PUBLIC_CLIENT.clientId });
		assert.deepEqual(await connection(), { kind: "signedIn", username: ME.username });
		assert.deepEqual(await keptIds(server, owner), ids());
	});
});

test("e2e: a sign-in that ran out is renewed once for many asking at once; one X ended asks for a new one", async () => {
	await withPi(async () => {
		x.saved = many(3);
		await signIn(server);
		// X takes the token no more, hours early.
		x.access = "another";
		await Promise.all([refresh(), refresh(), refresh()]);
		assert.equal(x.renewals, 1);
		assert.equal(await problem(), null);

		x.access = "another";
		x.revoked = true;
		await refresh();
		assert.equal((await problem())?.kind, "signIn");
		assert.deepEqual(await connection(), { kind: "signedOut" });
		assert.deepEqual(await keptIds(server, owner), ids(), "what is kept stays");
		x.revoked = false;
		await signIn(server);
		assert.equal(await problem(), null);
	});
});

test("e2e: what goes wrong at X is told apart (including Retry-After) and changes nothing kept", async () => {
	await withPi(async () => {
		x.saved = many(5);
		await signIn(server);
		const kept = ids();
		for (const [status, body, headers, kind] of [
			[402, { title: "CreditsDepleted", detail: "Your enrolled account has no credits." }, undefined, "credits"],
			[429, {}, { "retry-after": "42" }, "busy"],
			[503, {}, undefined, "unreachable"],
			[403, { title: "Forbidden", detail: "No." }, undefined, "other"],
		] as const) {
			x.failing = { status, body, ...(headers === undefined ? {} : { headers }) };
			await refresh();
			const got = await problem();
			assert.equal(got?.kind, kind);
			if (status === 429) assert.equal(got?.detail, "Retry in 42s");
			assert.deepEqual(await keptIds(server, owner), kept);
			assert.equal((await connection()).kind, "signedIn");
		}
		x.failing = undefined;
		x.saved = [saved("9990", "Back online"), ...x.saved];
		await refresh();
		assert.equal(await problem(), null);
		assert.equal((await keptIds(server, owner))[0], "9990");
	});
});

test("e2e: a sign-in refused at X says so, and signing out keeps the posts but no sign-in", async () => {
	await withPi(async () => {
		x.allows = false;
		await signIn(server);
		assert.equal((await problem())?.kind, "refused");
		assert.deepEqual(await connection(), { kind: "signedOut" });
		x.allows = true;
		x.saved = many(4);
		await signIn(server);
		const thing = await accountOf(server);
		await withStore(server, (store, root) => store.signOut({ thing }, root));
		assert.deepEqual(await connection(), { kind: "signedOut" });
		const before = x.asked.length;
		await refresh();
		assert.equal(x.asked.length, before, "signed out, X is asked nothing");
		assert.deepEqual(await keptIds(server, owner), ids());
	});
});

test("e2e: only Pi Admins see bookmarks or sign in (Editors and Viewers are refused), and no secret comes out", async () => {
	await withPi(async () => {
		x.saved = many(2);
		await signIn(server);
		const pi = await piOf(server);
		const [bea, cal] = await Promise.all([
			person(server, { name: "Bea", in: [pi], role: "editor" }, ctx),
			person(server, { name: "Cal", in: [pi], role: "viewer" }, ctx),
		]);
		await assert.rejects(withAccount(server, bea.person, async (account) => assert.ok(account.posts)));
		await assert.rejects(withAccount(server, cal.person, async (account) => assert.ok(account.posts)));
		await withAccount(server, owner, async (account) => {
			assert.equal(typeof account.setApp, "function");
			const shown = JSON.stringify(
				[account.connection, account.clientId, account.hasSecret, account.problem].map((one) => one!.value),
			);
			for (const secret of [CLIENT.secret, x.access, x.refresh]) assert.ok(!shown.includes(secret));
		});
	});
});

test("e2e: a page still on account v1 can read its posts after media signing is added", async () => {
	await withPi(async () => {
		x.saved = many(2);
		await signIn(server);
		const workspace = await piOf(server);
		const thing = await accountOf(server);
		const client = await server.client({ kind: "person", person: owner, name: "Owner" }, ctx);
		await client.root(
			async (root) => {
				const old = await root.get(AccountKindV1.contract, { workspace, thing });
				assert.equal(old.connection!.value.kind, "signedIn");
				assert.equal((await old.post!({ id: "9000" }, root))?.id, "9000");
			},
			withAbortSignal(AbortSignal.timeout(8000), ctx),
		);
	});
});

test("e2e: the media route serves X's media whole and in parts, only to signed-in admins, and nothing else", async () => {
	await withPi(async () => {
		const get = (of: string, headers: Record<string, string> = {}, as: PersonId | null = owner) =>
			fetch(`http://127.0.0.1:${server.port}${mediaPath(of)}`, {
				headers: {
					...headers,
					...(as
						? { Authorization: `Bearer ${server.token({ kind: "person", person: as, name: "Reader" })}` }
						: {}),
				},
			});
		const picture = "https://pbs.twimg.com/media/a.png?name=small";
		const viewer = await person(server, { name: "Reader", in: [await piOf(server)], role: "viewer" }, ctx);
		const denied = await get(picture, {}, viewer.person);
		assert.equal(denied.status, 403);
		const served = await get(picture);
		assert.equal(served.status, 200);
		assert.equal(served.headers.get("content-type"), "image/png");
		assert.match(served.headers.get("cache-control") ?? "", /immutable/);
		assert.equal((await get(picture, {}, null)).status, 401);

		const film = "https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1280x720/x.mp4?tag=12";
		const whole = await get(film);
		assert.equal(whole.headers.get("content-type"), "video/mp4");
		assert.deepEqual(Buffer.from(await whole.arrayBuffer()), VIDEO);
		const part = await get(film, { Range: "bytes=300000-600000" });
		assert.equal(part.status, 206);
		assert.deepEqual(Buffer.from(await part.arrayBuffer()), VIDEO.subarray(300_000, 600_001));

		const asked = x.media.length;
		for (const elsewhere of [
			"https://example.com/media/a.png",
			"http://pbs.twimg.com/media/a.png",
			"https://pbs.twimg.com.example.com/media/a.png",
			"https://me:you@pbs.twimg.com/media/a.png",
			"https://pbs.twimg.com:8443/media/a.png",
			"file:///etc/passwd",
			"nowhere",
			"",
		])
			assert.equal((await get(elsewhere)).status, 404, elsewhere);
		assert.equal(x.media.length, asked, "nothing else is fetched");
		assert.equal((await get("https://pbs.twimg.com/media/missing.png")).status, 404);
		assert.equal((await get("https://pbs.twimg.com/media/page")).status, 502, "no page of X's is served as Pi's");
	});
});

test("e2e: which chat is about which post is kept", async () => {
	await withPi(async () => {
		const session = await makeChat(server, "About it", null as never, []);
		await withAccount(server, owner, async (account, root) => {
			await account.noteChat!({ session, post: "9000" }, root);
			const chats = await account.chats!.watch(root);
			assert.deepEqual(chats.value.rows, [{ session, post: "9000" }]);
			await chats.stop();
		});
	});
});
