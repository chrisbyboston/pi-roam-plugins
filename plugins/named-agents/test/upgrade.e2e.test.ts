import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, type IdOf, withTicks } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { ownerOf, piOf, plugins } from "../../../test-support/chats.ts";
import { Library, SelectionKind } from "../contract.ts";
import { opie } from "../opie.generated.ts";

const ctx = BACKGROUND_CONTEXT;
// A real v1 plugin store. The new declarations must read both a session snapshot and a user library.
test("upgrading old chats and saved roles preserves AGY choices and never grants Muse implicitly", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "named-agents-v1-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const [current] = plugins("named-agents");
	for (const name of ["plugin.json", "plugin.ts", "contract.ts", "opie.generated.ts"])
		await copyFile(join(current!, name), join(dir, name));
	await writeFile(
		join(dir, "server.ts"),
		`
 import { defineFacet } from '@earendil-works/pi-roam/v1';
 import { thingServer } from '@earendil-works/pi-roam/v1/server';
 import { Preferences } from '@earendil-works/pi-roam/v1/server/preferences';
 import { SelectionV1Kind as kind,SelectionV1,LibraryV1 } from './contract.ts';
 import {opie} from './opie.generated.ts';
 import {named} from './plugin.ts';
 const stored=named.thingValue(kind,'snapshot',{version:1,schema:SelectionV1,empty:{profile:opie,antigravity:false}});
 const library=named.preference('library',{version:1,schema:LibraryV1,default:{opieAgy:true,roles:[]}});
 export default defineFacet((host,self)=>{
 self.contribute(Preferences,[library]);
 thingServer(host,kind,{values:[stored],making:async({thing,input},ctx)=>{await stored.start(thing,input,ctx)},implement:({thing,self})=>({selection:()=>stored.at(self,thing).value})});
 });`,
	);
	let server = await testServer({ plugins: [dir] }, ctx);
	t.after(() => server.close(ctx));
	const workspace = await piOf(server);
	const person = await ownerOf(server);
	const principal = { kind: "person", person, name: "Owner" } as const;
	const input = { profile: { ...opie, id: "prior", instructions: "Prior instructions" }, antigravity: true };
	const thing = (await server.host.root(
		async (root) =>
			(
				await thingsStore(server.host, root)
			).make(
				{ workspace, by: { kind: "person", person }, kind: SelectionKind.name, name: "Older role", input },
				root,
			),
		ctx,
	)) as IdOf<typeof SelectionKind>;
	await server.host.root(
		async (root) => {
			const pref = await root.get(MyPreferences, { key: Library.name });
			await pref.set({ value: { opieAgy: false, roles: [input] }, version: 1 }, root);
		},
		ctx,
		{ principal },
	);
	await server.stop(ctx);
	server = await testServer({ plugins: [current!], dataDir: server.dataDir }, ctx);
	await server.host.root(
		async (root) => {
			const ref = await root.get(SelectionKind.contract, { workspace, thing });
			const expected = { ...input, muse: false };
			assert.deepEqual(withTicks(ref, "read")?.selection.value, expected);
			const pref = await root.get(MyPreferences, { key: Library.name });
			assert.deepEqual(pref.current.value, {
				version: 2,
				value: { opieAgy: false, opieMuse: false, roles: [expected] },
			});
		},
		ctx,
		{ principal },
	);
});
