// The settings kind on the server (`kindServer`): Global seed and defaults, partial configure, concurrent changes to
// different fields both hold, access control (agents never edit even as admins; viewers read only), and reload.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { ids, type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, type ToolHooks, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { COMMAND_TOOL, DEFAULT_QUIET_AFTER, type WatchdogId, WatchdogKind } from "../contract.ts";
import { watchdogPlugin } from "../plugin.ts";
import watchdogServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof WatchdogKind>;
beforeEach(async () => {
	k = await kindServer({ name: watchdogPlugin.name, root: ROOT, server: watchdogServer }, WatchdogKind, context);
});
afterEach(() => k.close());

/** The settings thing seeded in Global (`k.pi`). */
async function seededInGlobal(): Promise<WatchdogId> {
	return k.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: WatchdogKind.name });
		const id = await until(one.thing, (value) => value !== "", within("seeded watchdog", ctx));
		return id as WatchdogId;
	}, context);
}

/** Makes an Admin person in `where`. */
async function adminIn(name: string, where = k.pi) {
	const p = await k.person(name, where);
	await k.role(where, where, { kind: "person", person: p.person }, "admin");
	return p;
}

it("is seeded once in Global with warning on and timeout off, and honors initial input on overrides", async () => {
	const ann = await adminIn("Ann");
	const seeded = await seededInGlobal();
	await k.holding(ann, k.pi, seeded, async (ref, ctx) => {
		await until(ref.quietAfter!, (value) => value === DEFAULT_QUIET_AFTER, within("default quietAfter", ctx));
		assert.equal(ref.defaultTimeout!.value, null);
	});

	const sub = await k.workspace(ids.session("s-custom"));
	const custom = await k.thingIn(sub, "Custom", { quietAfter: 120, defaultTimeout: 45 });
	await k.holding(ann, sub, custom, async (ref, ctx) => {
		await until(ref.quietAfter!, (value) => value === 120, within("custom quietAfter", ctx));
		assert.equal(ref.defaultTimeout!.value, 45);
	});
});

it("partial configure changes only the fields given and can turn defaultTimeout back off", async () => {
	const ann = await adminIn("Ann");
	const seeded = await seededInGlobal();
	await k.holding(ann, k.pi, seeded, async (ref, ctx) => {
		await ref.configure!({ defaultTimeout: 180 }, ctx);
		await until(ref.defaultTimeout!, (value) => value === 180, within("timeout set", ctx));
		assert.equal(ref.quietAfter!.value, DEFAULT_QUIET_AFTER);

		await ref.configure!({ quietAfter: 90 }, ctx);
		await until(ref.quietAfter!, (value) => value === 90, within("quietAfter set", ctx));
		assert.equal(ref.defaultTimeout!.value, 180);

		await ref.configure!({ defaultTimeout: null }, ctx);
		await until(ref.defaultTimeout!, (value) => value === null, within("timeout cleared", ctx));
		assert.equal(ref.quietAfter!.value, 90);
	});
});

it("two concurrent partial configure calls both hold", async () => {
	const ann = await adminIn("Ann");
	const seeded = await seededInGlobal();
	await k.holding(ann, k.pi, seeded, async (ref, ctx) => {
		await Promise.all([ref.configure!({ quietAfter: 120 }, ctx), ref.configure!({ defaultTimeout: 240 }, ctx)]);
		await until(ref.quietAfter!, (value) => value === 120, within("quietAfter applied", ctx));
		await until(ref.defaultTimeout!, (value) => value === 240, within("defaultTimeout applied", ctx));
	});
});

it("lets a viewer read only, an admin edit, and agents never edit even with admin role", async () => {
	const session = ids.session("s-access");
	const workspace = await k.workspace(session);
	const thing = await k.thingIn(workspace, "Project watchdog", { quietAfter: 300, defaultTimeout: 60 });

	const viewer = await k.person("Vera", workspace);
	await k.role(workspace, thing, { kind: "person", person: viewer.person }, "viewer");
	assert.deepEqual(await k.granted(viewer, workspace, thing), ["defaultTimeout", "quietAfter", "read"]);
	await k.holding(viewer, workspace, thing, async (ref, ctx) => {
		assert.equal(ref.configure, undefined);
		await until(ref.quietAfter!, (value) => value === 300, within("viewer reads quietAfter", ctx));
		assert.equal(ref.defaultTimeout!.value, 60);
	});

	const admin = await adminIn("Ada", workspace);
	assert.deepEqual(await k.granted(admin, workspace, thing), [
		"configure",
		"defaultTimeout",
		"edit",
		"quietAfter",
		"read",
	]);

	// Even when given Admin on the thing itself, `edit` is `for: "people"` so an agent can never lift its own timeout.
	await k.role(workspace, thing, { kind: "agent", session }, "admin");
	const agent = { kind: "worker", session } as const;
	assert.deepEqual(await k.granted(agent, workspace, thing), ["defaultTimeout", "quietAfter", "read", "use"]);
	await k.holding(agent, workspace, thing, async (ref, ctx) => {
		assert.equal(ref.configure, undefined);
		await until(ref.quietAfter!, (value) => value === 300, within("agent reads quietAfter", ctx));
		assert.equal(ref.defaultTimeout!.value, 60);
	});
});

it("keeps stored values across a server facet reload while held", async () => {
	const ann = await adminIn("Ann");
	const seeded = await seededInGlobal();
	await k.holding(ann, k.pi, seeded, async (ref, ctx) => {
		await ref.configure!({ quietAfter: 45, defaultTimeout: 15 }, ctx);
		await until(ref.defaultTimeout!, (value) => value === 15, within("saved before reload", ctx));
		await k.reload();
		await until(ref.state, (state) => state.kind === "live", within("live after reload", ctx));
		assert.equal(ref.quietAfter!.value, 45);
		assert.equal(ref.defaultTimeout!.value, 15);
	});
});

it("gives no hook or prompt while timeout is off, and chains arguments and checks terminal tools while on", async () => {
	const session = ids.session("s-part");
	const workspace = await k.workspace(session);
	const offThing = await k.thingIn(workspace, "Off", { quietAfter: 120, defaultTimeout: null });
	await k.giving({ session, workspace }, [offThing], async (part) => {
		assert.equal(part.hooks, undefined);
		assert.equal(part.prompt, undefined);
	});

	const ann = await adminIn("Ann", workspace);
	await k.holding(ann, workspace, offThing, async (ref, ctx) => {
		await ref.configure!({ defaultTimeout: 30 }, ctx);
		await until(ref.defaultTimeout!, (value) => value === 30, within("set 30s", ctx));
	});

	await k.giving({ session, workspace }, [offThing], async (part, ctx) => {
		assert.equal(part.hooks?.length, 1);
		const reg = part.hooks![0]!;
		assert.equal(reg.task, ToolTask.definition.name);
		const beforeTool = (reg.handlers as Partial<ToolHooks>).beforeTool!;
		// Preserves changes from earlier beforeTool hooks when adding timeout.
		const added = await beforeTool(
			{ type: "toolCall", id: "c1", name: COMMAND_TOOL, arguments: { command: "echo hi", extra: "kept" } },
			{} as never,
			ctx,
		);
		assert.deepEqual(added, { arguments: { command: "echo hi", extra: "kept", timeout: 30 } });
		// Leaves non-bash calls, explicit timeouts and invalid timeouts untouched.
		assert.equal(
			await beforeTool({ type: "toolCall", id: "c2", name: "read", arguments: { path: "a" } }, {} as never, ctx),
			undefined,
		);
		assert.equal(
			await beforeTool(
				{ type: "toolCall", id: "c3", name: COMMAND_TOOL, arguments: { command: "sleep 2", timeout: 120 } },
				{} as never,
				ctx,
			),
			undefined,
		);
		assert.equal(
			await beforeTool(
				{ type: "toolCall", id: "c4", name: COMMAND_TOOL, arguments: { command: "echo no", timeout: 0 } },
				{} as never,
				ctx,
			),
			undefined,
		);

		// Prompt mentions terminals only when the agent has them.
		const section = part.prompt![0]!;
		const withoutTerminals = await section.render(
			{
				agent: { tools: [{ name: COMMAND_TOOL }], callable: [{ name: COMMAND_TOOL }] } as never,
				shown: {},
			} as never,
			ctx,
		);
		assert.match(withoutTerminals ?? "", /30 seconds/);
		assert.ok(!(withoutTerminals ?? "").includes("pi__terminals__tools__open"));
		const withTerminals = await section.render(
			{
				agent: {
					tools: [{ name: COMMAND_TOOL }, { name: CODEMODE_TOOL_NAME }],
					callable: [{ name: COMMAND_TOOL }, { name: "pi__terminals__tools__open" }],
				} as never,
				shown: {},
			} as never,
			ctx,
		);
		assert.match(withTerminals ?? "", /pi__terminals__tools__open/);
	});
});
