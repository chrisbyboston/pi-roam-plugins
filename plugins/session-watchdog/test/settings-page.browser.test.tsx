// The settings form in a real Chromium on a real server (`componentPage`): initial values, fractional minutes editing,
// toggling the default timeout switch on and off, live read-only view for a viewer, and showing a failed save while
// keeping the draft.

import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { WatchdogKind } from "../contract.ts";
import { formatMinutes, parseMinutes } from "../settings-page.tsx";

it("round-trips fractional minutes losslessly and rejects invalid values", () => {
	for (const seconds of [1, 10, 15, 30, 45, 59, 60, 90, 600, 86400, 604800]) {
		const text = formatMinutes(seconds);
		assert.equal(parseMinutes(text, 1, 604800), seconds, `${seconds}s -> "${text}"`);
	}
	assert.equal(formatMinutes(600), "10");
	assert.equal(formatMinutes(30), "0.5");
	assert.equal(parseMinutes("", 10, 86400), undefined);
	assert.equal(parseMinutes("0", 10, 86400), undefined);
	assert.equal(parseMinutes("-1", 10, 86400), undefined);
	assert.equal(parseMinutes("abc", 10, 86400), undefined);
	assert.equal(parseMinutes("0.1", 10, 86400), undefined, "6 seconds is below quietAfter minimum (10s)");
	assert.equal(parseMinutes("2000", 10, 86400), undefined, "above 24h maximum");
});

it("edits quiet warning and default timeout as admin, and shows values read-only to a viewer", async () => {
	const page = await componentPage({ as: "admin" });
	const thing = await page.make(WatchdogKind, { name: "Team watchdog" });
	page.show(thing);
	await page.loaded();

	const quietInput = (await page.screen.findByLabelText("Warn when a command prints nothing for")) as HTMLInputElement;
	assert.equal(quietInput.value, "10");

	const toggle = await page.screen.findByRole("switch", { name: "Stop commands without a timeout after" });
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	assert.ok(
		document.querySelector('[data-watchdog-field="defaultTimeout"]') === null,
		"timeout input hidden while off",
	);
	await page.screen.findByText("The agent can still give a command its own longer timeout.");

	// Edit quietAfter using fractional minutes (0.5 min = 30s).
	await page.user.clear(quietInput);
	await page.user.type(quietInput, "0.5");
	const quietSave = document.querySelector<HTMLButtonElement>('[data-watchdog-save="quietAfter"]');
	assert.ok(quietSave !== null, "save button shown after change");
	await page.user.click(quietSave);
	await waitFor(() => assert.ok(document.querySelector('[data-watchdog-save="quietAfter"]') === null));
	assert.equal(quietInput.value, "0.5");

	// Turn default timeout on, then change it to 1.5 minutes (90s).
	await page.user.click(toggle);
	const timeoutInput = (await waitFor(() => {
		const el = document.querySelector<HTMLInputElement>('[data-watchdog-field="defaultTimeout"]');
		assert.ok(el !== null, "timeout minutes input shown once enabled");
		return el;
	})) as HTMLInputElement;
	assert.equal(toggle.getAttribute("aria-checked"), "true");
	assert.equal(timeoutInput.value, "15");

	await page.user.clear(timeoutInput);
	await page.user.type(timeoutInput, "1.5");
	const timeoutSave = document.querySelector<HTMLButtonElement>('[data-watchdog-save="defaultTimeout"]');
	assert.ok(timeoutSave !== null, "timeout save button shown");
	await page.user.click(timeoutSave);
	await waitFor(() => assert.ok(document.querySelector('[data-watchdog-save="defaultTimeout"]') === null));
	assert.equal(timeoutInput.value, "1.5");

	// Turn default timeout back off.
	await page.user.click(toggle);
	await waitFor(() => assert.ok(document.querySelector('[data-watchdog-field="defaultTimeout"]') === null));
	assert.equal(toggle.getAttribute("aria-checked"), "false");

	// Verify exact configure calls made to the server.
	const configures = page.calls.log
		.filter((call) => call.contract === WatchdogKind.contract.name && call.method === "configure")
		.map((call) => call.args[0]);
	assert.deepEqual(configures, [
		{ quietAfter: 30 },
		{ defaultTimeout: 900 },
		{ defaultTimeout: 90 },
		{ defaultTimeout: null },
	]);

	// Switch to Viewer live: values stay visible, controls are gone.
	await page.setRole("viewer");
	await waitFor(() => assert.ok(document.querySelector('[data-watchdog-field="quietAfter"]') === null));
	assert.ok(page.screen.queryByRole("switch") === null, "viewer has no switch");
	await page.screen.findByText("0.5 min");
	await page.screen.findByText("Off");
});

it("shows a failed save on the error line and keeps the typed draft", async () => {
	const page = await componentPage({ as: "admin" });
	const thing = await page.make(WatchdogKind, { name: "Failing watchdog" });
	page.show(thing);
	await page.loaded();

	const quietInput = (await page.screen.findByLabelText("Warn when a command prints nothing for")) as HTMLInputElement;
	page.calls.refuse(WatchdogKind, "configure", new Error("Disk full."));
	await page.user.clear(quietInput);
	await page.user.type(quietInput, "2.5");
	const saveButton = document.querySelector<HTMLButtonElement>('[data-watchdog-save="quietAfter"]');
	assert.ok(saveButton !== null);
	await page.user.click(saveButton);

	await waitFor(() =>
		assert.match(document.querySelector("[data-error-line]")?.textContent ?? "", /Disk full\./, "error shown"),
	);
	assert.equal(quietInput.value, "2.5", "draft kept after failed save");
});
