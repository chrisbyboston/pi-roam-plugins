#!/usr/bin/env node
// Discovers and validates every test file, TLA+ spec, and standalone eval runner in the repository.
//
// Layers (under plugins/<plugin>/test/):
//   python   : <name>_test.py
//   unit     : <name>.test.ts              (single dot; no server/browser harness)
//   property : (<name>.)?property.test.ts  (seeded property tests; no server/browser harness)
//   server   : (<name>.)?e2e.test.ts       (hermetic Pi Roam testServer)
//   browser  : (<name>.)?browser.test.ts   (headless Chromium via openPage)
//   stress   : (<name>.)?stress.test.ts    (timing sweeps and many-round concurrency)
//   eval     : (<name>.)?eval.test.ts      (live models; allowed only under npm run eval)
//
// TLA+ specs (under plugins/<plugin>/spec/):
//   <Name>.tla + <Name>.cfg + Mutant*.cfg (each mutant must declare `\* expect: <line>`)
//
// Standalone eval scripts:
//   plugins/<plugin>/evals/run.ts

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Temporary classification for live-model files that cannot yet be edited or renamed because another active worktree
 * (`session-inspector`) holds uncommitted work in `plugins/session-eval/`. Remove each entry once that file can be
 * renamed to `*.eval.test.ts` (or covered deterministically).
 */
const FROZEN_EVAL_FILES = new Set([
	"plugins/session-eval/test/inspect.e2e.test.ts",
	"plugins/session-eval/test/inspect.browser.test.ts",
]);

const RESERVED_LAYER_NAMES = new Set([
	"property.test.ts",
	"e2e.test.ts",
	"browser.test.ts",
	"stress.test.ts",
	"eval.test.ts",
]);

const ALL_LAYERS = ["python", "unit", "property", "server", "browser", "stress", "eval"] as const;
type Layer = (typeof ALL_LAYERS)[number];

const LAYER_RULES: readonly { readonly layer: Layer; readonly pattern: RegExp }[] = [
	{ layer: "python", pattern: /^[a-z0-9_]+_test\.py$/ },
	{ layer: "property", pattern: /^(?:[a-z0-9-]+\.)?property\.test\.ts$/ },
	{ layer: "server", pattern: /^(?:[a-z0-9-]+\.)?e2e\.test\.ts$/ },
	{ layer: "browser", pattern: /^(?:[a-z0-9-]+\.)?browser\.test\.ts$/ },
	{ layer: "stress", pattern: /^(?:[a-z0-9-]+\.)?stress\.test\.ts$/ },
	{ layer: "eval", pattern: /^(?:[a-z0-9-]+\.)?eval\.test\.ts$/ },
	{ layer: "unit", pattern: /^[a-z0-9-]+\.test\.ts$/ },
];

const JS_TS_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const NODE_TEST_IMPORT = /(?:from|import\s*\(|require\s*\()\s*["']node:test["']/;
const PY_TEST_IMPORT = /^\s*(?:import\s+(?:unittest|pytest)\b|from\s+(?:unittest|pytest)\b)/m;
const UNIT_FORBIDDEN_IMPORTS = /\b(?:testServer|openPage|Browser|kindServer|testHarness)\b/;

type TlaSpec = {
	readonly dir: string;
	readonly tla: string;
	readonly config: string;
	readonly mutants: readonly { readonly config: string; readonly expect: string }[];
};

/** Every tracked or untracked non-ignored file in the repository, sorted, POSIX-relative. */
function repoFiles(): string[] {
	const raw = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
		cwd: REPO_ROOT,
		encoding: "utf8",
	});
	return raw
		.split("\0")
		.filter((file) => file.length > 0 && existsSync(join(REPO_ROOT, file)))
		.sort();
}

function isTestLikeName(fileName: string): boolean {
	return (
		/\.test\.[^.]+$/.test(fileName) ||
		/\.spec\.[^.]+$/.test(fileName) ||
		/_test\.[^.]+$/.test(fileName) ||
		/^test_.*\.py$/.test(fileName)
	);
}

function importsTestRunner(relPath: string): boolean {
	if (JS_TS_EXT.test(relPath)) return NODE_TEST_IMPORT.test(readFileSync(join(REPO_ROOT, relPath), "utf8"));
	if (relPath.endsWith(".py")) return PY_TEST_IMPORT.test(readFileSync(join(REPO_ROOT, relPath), "utf8"));
	return false;
}

function classify(relPath: string): { readonly layer: Layer } | { readonly error: string } {
	const parts = relPath.split("/");
	if (parts.length !== 4 || parts[0] !== "plugins" || parts[2] !== "test") {
		return { error: `${relPath}: test files must live directly in plugins/<plugin>/test/` };
	}
	if (FROZEN_EVAL_FILES.has(relPath)) return { layer: "eval" };
	const fileName = parts[3]!;
	const matches: Layer[] = [];
	for (const { layer, pattern } of LAYER_RULES) {
		if (layer === "unit" && RESERVED_LAYER_NAMES.has(fileName)) continue;
		if (pattern.test(fileName)) matches.push(layer);
	}
	if (matches.length === 1) return { layer: matches[0]! };
	return {
		error:
			`${relPath}: fits no test layer. Expected one of: ` +
			`<name>.test.ts (unit), <name>.property.test.ts (property), <name>_test.py (python), ` +
			`(<name>.)?e2e.test.ts (server), (<name>.)?browser.test.ts (browser), ` +
			`(<name>.)?stress.test.ts (stress), (<name>.)?eval.test.ts (eval).`,
	};
}

function discoverTla(files: readonly string[], filterFolders: readonly string[]) {
	const errors: string[] = [];
	const specDirs = new Map<string, string[]>();

	for (const rel of files) {
		if (!rel.endsWith(".tla") && !rel.endsWith(".cfg")) continue;
		const parts = rel.split("/");
		if (parts.length !== 4 || parts[0] !== "plugins" || parts[2] !== "spec") {
			errors.push(`${rel}: TLA+ specs and configs must live in plugins/<plugin>/spec/`);
			continue;
		}
		const dirRel = parts.slice(0, 3).join("/");
		const list = specDirs.get(dirRel) ?? [];
		list.push(parts[3]!);
		specDirs.set(dirRel, list);
	}

	const specs: TlaSpec[] = [];
	for (const [dirRel, fileNames] of [...specDirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		if (filterFolders.length > 0 && !filterFolders.includes(dirRel)) continue;
		const tlas = fileNames.filter((f) => f.endsWith(".tla")).sort();
		const cfgs = fileNames.filter((f) => f.endsWith(".cfg")).sort();
		if (tlas.length === 0) {
			errors.push(`${dirRel}: has .cfg files (${cfgs.join(", ")}) but no .tla spec`);
			continue;
		}
		if (tlas.length > 1) {
			errors.push(`${dirRel}: expected one .tla spec per spec/ folder, found ${tlas.join(", ")}`);
			continue;
		}
		const tla = tlas[0]!;
		const baseCfg = `${tla.slice(0, -4)}.cfg`;
		if (!cfgs.includes(baseCfg)) {
			errors.push(`${dirRel}: missing base config ${baseCfg} for ${tla}`);
			continue;
		}
		const mutants: { readonly config: string; readonly expect: string }[] = [];
		for (const cfg of cfgs) {
			if (cfg === baseCfg) continue;
			if (!cfg.startsWith("Mutant")) {
				errors.push(`${dirRel}/${cfg}: config must be ${baseCfg} or Mutant*.cfg`);
				continue;
			}
			const content = readFileSync(join(REPO_ROOT, dirRel, cfg), "utf8");
			const match = /^\\\*\s*expect:\s*(.+)$/m.exec(content);
			if (match === null || match[1]!.trim() === "") {
				errors.push(`${dirRel}/${cfg}: mutant config must declare \`\\* expect: <TLC violation line>\``);
				continue;
			}
			mutants.push({ config: cfg, expect: match[1]!.trim() });
		}
		specs.push({ dir: dirRel, tla, config: baseCfg, mutants });
	}
	return { specs, errors };
}

function discoverAll(tlaFilterFolders: readonly string[] = []) {
	const errors: string[] = [];
	const byLayer = Object.fromEntries(ALL_LAYERS.map((layer) => [layer, [] as string[]])) as Record<Layer, string[]>;

	for (const frozen of FROZEN_EVAL_FILES) {
		if (!existsSync(join(REPO_ROOT, frozen))) {
			errors.push(`FROZEN_EVAL_FILES entry no longer exists (remove it): ${frozen}`);
		}
	}

	const files = repoFiles();
	const evalRuns = files.filter((rel) => /^plugins\/[^/]+\/evals\/run\.ts$/.test(rel));

	for (const rel of files) {
		if (!isTestLikeName(basename(rel)) && !importsTestRunner(rel)) continue;
		const result = classify(rel);
		if ("error" in result) {
			errors.push(result.error);
			continue;
		}
		byLayer[result.layer].push(rel);
		if (result.layer === "unit" || result.layer === "property") {
			const source = readFileSync(join(REPO_ROOT, rel), "utf8");
			const match = UNIT_FORBIDDEN_IMPORTS.exec(source);
			if (match !== null) {
				errors.push(
					`${rel} (${result.layer} layer) uses server/browser harness (${match[0]}); name it *.e2e.test.ts or *.browser.test.ts.`,
				);
			}
		}
	}

	const tla = discoverTla(files, tlaFilterFolders);
	errors.push(...tla.errors);

	return { byLayer, evalRuns, specs: tla.specs, errors };
}

function isLayer(name: string | undefined): name is Layer {
	return name !== undefined && (ALL_LAYERS as readonly string[]).includes(name);
}

const args = process.argv.slice(2);
const mode = args[0];

if (mode === "--tla-json") {
	const filterFolders = args.slice(1).map((folder) => relative(REPO_ROOT, resolve(folder)).replace(/\/+$/, ""));
	const { specs, errors } = discoverAll(filterFolders);
	if (errors.length > 0) {
		for (const err of errors) console.error(`error: ${err}`);
		process.exit(1);
	}
	console.log(JSON.stringify(specs));
} else if (mode === "--eval-runs") {
	const { evalRuns, errors } = discoverAll();
	if (errors.length > 0) {
		for (const err of errors) console.error(`error: ${err}`);
		process.exit(1);
	}
	for (const file of evalRuns) console.log(file);
} else if (mode === "--list") {
	const layer = args[1];
	if (!isLayer(layer)) {
		console.error(`error: unknown layer "${layer ?? ""}" (expected one of: ${ALL_LAYERS.join(", ")})`);
		process.exit(1);
	}
	const { byLayer, errors } = discoverAll();
	if (errors.length > 0) {
		for (const err of errors) console.error(`error: ${err}`);
		process.exit(1);
	}
	for (const file of byLayer[layer]) console.log(file);
} else if (mode === "--verify") {
	const { byLayer, evalRuns, specs, errors } = discoverAll();
	if (errors.length > 0) {
		for (const err of errors) console.error(`error: ${err}`);
		process.exit(1);
	}
	const summary = ALL_LAYERS.map((layer) => `${layer}=${byLayer[layer].length}`).join(", ");
	const mutantCount = specs.reduce((sum, spec) => sum + spec.mutants.length, 0);
	console.log(
		`ok test layers: ${summary}, eval-runs=${evalRuns.length}, tla=${specs.length} specs (${mutantCount} mutants)`,
	);
} else {
	console.error("usage: discover-tests.ts <--verify | --list <layer> | --eval-runs | --tla-json [spec-dir ...]>");
	process.exit(1);
}
