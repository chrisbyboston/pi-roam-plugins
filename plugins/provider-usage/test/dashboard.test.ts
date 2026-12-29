import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readDashboard } from "../adapters/dashboard.ts";

test("dashboard: only Google falls back when the shared helper is absent", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "dashboard-helper-"));
	const path = process.env.PATH;
	t.after(async () => {
		process.env.PATH = path;
		await rm(dir, { recursive: true, force: true });
	});
	const script = `#!/bin/sh
case "$*" in
 *pi-dashboards.py) echo "python3: can't open file '/home/cua/pi-dashboards.py': [Errno 2] No such file or directory" >&2; exit 2;;
 *pi-google.py) echo '{"balanceCents":4250}';;
 *) exit 8;;
esac
`;
	await writeFile(join(dir, "cua-desktop"), script, { mode: 0o700 });
	process.env.PATH = dir;
	assert.deepEqual(await readDashboard('{"email":"test@example.org"}', new AbortController().signal), {
		balanceCents: 4250,
	});
	await assert.rejects(readDashboard('{"site":"refuseless"}', new AbortController().signal));
});
