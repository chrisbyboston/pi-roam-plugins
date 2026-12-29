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
for (const version of [1, 2]) {
	test(`upgrading v${version} chats and saved roles preserves workers without pinning a model`, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), `named-agents-v${version}-`));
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
 import { SelectionV${version}Kind as kind,SelectionV${version} as selection,LibraryV${version} as preferences } from './contract.ts';
 import {opie} from './opie.generated.ts';
 import {named} from './plugin.ts';
 const stored=named.thingValue(kind,'snapshot',{version:${version},${version === 2 ? "migrate:()=>{throw new Error('fixture')}," : ""}schema:selection,empty:{profile:opie,antigravity:false}});
 const library=named.preference('library',{version:${version},${version === 2 ? "migrate:()=>{throw new Error('fixture')}," : ""}schema:preferences,default:{opieAgy:true,${version === 2 ? "opieMuse:false," : ""}roles:[]}});
 export default defineFacet((host,self)=>{
 self.contribute(Preferences,[library]);
 thingServer(host,kind,{values:[stored],${version === 2 ? "accepts:{1:{state:{selection:({profile,antigravity})=>({profile,antigravity})}}}," : ""}making:async({thing,input},ctx)=>{await stored.start(thing,input,ctx)},implement:({thing,self})=>({selection:()=>stored.at(self,thing).value})});
 });`,
		);
		let server = await testServer({ plugins: [dir] }, ctx);
		t.after(() => server.close(ctx));
		const workspace = await piOf(server);
		const person = await ownerOf(server);
		const principal = { kind: "person", person, name: "Owner" } as const;
		const input = {
			profile: { ...opie, id: "prior", instructions: "Prior instructions" },
			antigravity: true,
			...(version === 2 ? { muse: true } : {}),
		};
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
				await pref.set(
					{ value: { opieAgy: false, ...(version === 2 ? { opieMuse: true } : {}), roles: [input] }, version },
					root,
				);
			},
			ctx,
			{ principal },
		);
		await server.stop(ctx);
		server = await testServer({ plugins: [current!], dataDir: server.dataDir }, ctx);
		await server.host.root(
			async (root) => {
				const ref = await root.get(SelectionKind.contract, { workspace, thing });
				const expected = { ...input, muse: version === 2 };
				assert.deepEqual(withTicks(ref, "read")?.selection.value, expected);
				const pref = await root.get(MyPreferences, { key: Library.name });
				assert.deepEqual(pref.current.value, {
					version: 3,
					value: { opieAgy: false, opieMuse: version === 2, roles: [expected] },
				});
			},
			ctx,
			{ principal },
		);
	});
}
