// Loaded into every test file's process (`scripts/pi-roam-modules`): fails a file that is still running well after its last
// test. A test that timed out while it waited never closes its Pi and its page, and Node would wait for them for ever. A
// file that ends by itself is left alone, an error after its last test included, which `--test-force-exit` would hide.

import { after } from "node:test";

/** The file's own `after` hooks run in this time too: as long as the longest limit `scripts/check` gives one. */
const GRACE_MS = 60_000;

if (process.env.NODE_TEST_CONTEXT !== undefined)
	after(() => {
		setTimeout(() => {
			console.error(
				`still running ${GRACE_MS / 1000} s after its last test: something a test opened was never closed`,
			);
			process.exit(1);
		}, GRACE_MS).unref();
	});
