#!/usr/bin/env node
// Discovers and validates every test file and TLA+ spec in the repository by its visible naming convention.
//
// Layers (under plugins/<plugin>/test/):
//   python   : <name>_test.py
//   unit     : <name>.test.ts              (single dot; no server/browser harness)
//   property : (<name>.)?property.test.ts  (single-step/seeded property tests)
//   server   : (<name>.)?e2e.test.ts       (hermetic Pi Roam testServer)
//   browser  : (<name>.)?browser.test.ts   (headless Chromium via openPage)
//   stress   : (<name>.)?stress.test.ts    (timing sweeps and many-round concurrency)
//   eval     : (<name>.)?eval.test.ts      (live models; allowed only under npm run eval)
//
// TLA+ specs (under plugins/<plugin>/spec/):
//   <Name>.tla + <Name>.cfg + Mutant*.cfg (each mutant must declare `\* expect: <line>`)

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

const LAYER_RULES = [
	{ layer: "python", pattern: /^[a-z0-9_]+_test\.py$/ },
	{ layer: "property", pattern: /^(?:[a-z0-9-]+\.)?property\.test\.ts$/ },
	{ layer: "server", pattern: /^(?:[a-z0-9-]+\.)?e2e\.test\.ts$/ },
	{ layer: "browser", pattern: /^(?:[a-z0-9-]+\.)?browser\.test\.ts$/ },
	{ layer: "stress", pattern: /^(?:[a-z0-9-]+\.)?stress\.test\.ts$/ },
	{ layer: "eval", pattern: /^(?:[a-z0-9-]+\.)?eval\.test\.ts$/ },
	{ layer: "unit", pattern: /^[a-z0-9-]+\.test\.ts$/ },
];

const DETERMINISTIC_LAYERS = ["python", "unit", "property", "server", "browser", "stress"];
const ALL_LAYERS = [...DETERMINISTIC_LAYERS, "eval"];

const LIVE_PROVIDER_TARGETS = new Set(["test-support/real-models.ts"]);
const UNIT_FORBIDDEN_IMPORTS = /\b(?:testServer|openPage|Browser|kindServer|testHarness)\b/;

function walk(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === ".git") continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walk(full, out);
		else if (entry.isFile()) out.push(full);
	}
	return out;
}

function isTestLike(fileName) {
	return (
		/\.test\.[^.]+$/.test(fileName) ||
		/\.spec\.[^.]+$/.test(fileName) ||
		/_test\.[^.]+$/.test(fileName) ||
		/^test_.*\.py$/.test(fileName)
	);
}

function classify(relPath) {
	const parts = relPath.split("/");
	if (parts.length !== 4 || parts[0] !== "plugins" || parts[2] !== "test") {
		return { error: `${relPath}: test files must live directly in plugins/<plugin>/test/` };
	}
	if (FROZEN_EVAL_FILES.has(relPath)) return { layer: "eval" };
	const fileName = parts[3];
	const matches = [];
	for (const { layer, pattern } of LAYER_RULES) {
		if (layer === "unit" && RESERVED_LAYER_NAMES.has(fileName)) continue;
		if (pattern.test(fileName)) matches.push(layer);
	}
	if (matches.length === 1) return { layer: matches[0] };
	return {
		error:
			`${relPath}: fits no test layer. Expected one of: ` +
			`<name>.test.ts (unit), <name>.property.test.ts (property), <name>_test.py (python), ` +
			`(<name>.)?e2e.test.ts (server), (<name>.)?browser.test.ts (browser), ` +
			`(<name>.)?stress.test.ts (stress), (<name>.)?eval.test.ts (eval).`,
	};
}

const IMPORT_RE =
	/(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']|import\s*\(\s*["'](\.[^"']+)["']\s*\)/g;

/** Resolves all relative module specifiers from `absPath` to repo-relative paths. */
function relativeImportsOf(absPath, cache) {
	const cached = cache.get(absPath);
	if (cached !== undefined) return cached;
	const source = readFileSync(absPath, "utf8");
	const dir = dirname(absPath);
	const targets = [];
	for (const match of source.matchAll(IMPORT_RE)) {
		const spec = match[1] ?? match[2];
		if (spec === undefined) continue;
		const candidate = resolve(dir, spec);
		const resolved = existsSync(candidate) && statSync(candidate).isFile()
			? candidate
			: [".ts", ".tsx", ".mts", ".js", ".mjs"].map((ext) => `${candidate}${ext}`).find((p) => existsSync(p));
		if (resolved !== undefined) targets.push(resolved);
	}
	cache.set(absPath, targets);
	return targets;
}

/** Finds a shortest import chain from `startAbs` to any target matching `isForbidden`, or `null`. */
function findImportChain(startAbs, isForbidden, cache) {
	const queue = [[startAbs]];
	const visited = new Set([startAbs]);
	while (queue.length > 0) {
		const chain = queue.shift();
		const current = chain[chain.length - 1];
		for (const next of relativeImportsOf(current, cache)) {
			const rel = relative(REPO_ROOT, next);
			if (isForbidden(rel)) return [...chain, next].map((p) => relative(REPO_ROOT, p));
			if (!visited.has(next)) {
				visited.add(next);
				queue.push([...chain, next]);
			}
		}
	}
	return null;
}

/** Finds any `until(...)` call in `source` whose context argument is not wrapped in `within(...)` or `waitInHook`. */
function findUnnamedUntils(relPath, source) {
	const errors = [];
	// Strip line and block comments so comment text mentioning `until(` is ignored.
	const stripped = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, "");
	const re = /\buntil\s*\(/g;
	for (const match of stripped.matchAll(re)) {
		const openIndex = match.index + match[0].length - 1;
		let depth = 0;
		let closeIndex = -1;
		for (let i = openIndex; i < stripped.length; i += 1) {
			const ch = stripped[i];
			if (ch === "(") depth += 1;
			else if (ch === ")") {
				depth -= 1;
				if (depth === 0) {
					closeIndex = i;
					break;
				}
			}
		}
		if (closeIndex === -1) continue;
		const callText = stripped.slice(openIndex + 1, closeIndex);
		const line = stripped.slice(0, match.index).split("\n").length;
		// Accept direct `within(...)`, or a variable initialized via `within(...)`, or `waitInHook(..., (scoped) => until(..., scoped))`.
		const hasWithin = /\bwithin\s*\(/.test(callText);
		const trimmedCall = callText.trim().replace(/,\s*$/, "");
		const lastArg = trimmedCall.split(",").at(-1)?.trim() ?? "";
		const boundToWithin =
			/^[A-Za-z_$][\w$]*$/.test(lastArg) &&
			(new RegExp(`\\b(?:const|let)\\s+${lastArg}\\s*=\\s*within\\s*\\(`).test(stripped) ||
				new RegExp(`waitInHook\\s*\\([\\s\\S]{0,200}\\(${lastArg}\\)\\s*=>`).test(stripped));
		if (!hasWithin && !boundToWithin) {
			errors.push(`${relPath}:${line}: until(...) wait has no within("<what>", ctx) label`);
		}
	}
	return errors;
}

function discoverTla(filterFolders) {
	const errors = [];
	const allFiles = walk(join(REPO_ROOT, "plugins"));
	const specDirs = new Map();

	for (const full of allFiles) {
		const rel = relative(REPO_ROOT, full);
		if (!rel.endsWith(".tla") && !rel.endsWith(".cfg")) continue;
		const parts = rel.split("/");
		if (parts.length !== 4 || parts[0] !== "plugins" || parts[2] !== "spec") {
			errors.push(`${rel}: TLA+ specs and configs must live in plugins/<plugin>/spec/`);
			continue;
		}
		const dirRel = parts.slice(0, 3).join("/");
		if (!specDirs.has(dirRel)) specDirs.set(dirRel, []);
		specDirs.get(dirRel).push(parts[3]);
	}

	const specs = [];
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
		const tla = tlas[0];
		const baseCfg = `${tla.slice(0, -4)}.cfg`;
		if (!cfgs.includes(baseCfg)) {
			errors.push(`${dirRel}: missing base config ${baseCfg} for ${tla}`);
			continue;
		}
		const mutants = [];
		for (const cfg of cfgs) {
			if (cfg === baseCfg) continue;
			if (!cfg.startsWith("Mutant")) {
				errors.push(`${dirRel}/${cfg}: config must be ${baseCfg} or Mutant*.cfg`);
				continue;
			}
			const content = readFileSync(join(REPO_ROOT, dirRel, cfg), "utf8");
			const match = /^\\\*\s*expect:\s*(.+)$/m.exec(content);
			if (match === null || match[1].trim() === "") {
				errors.push(`${dirRel}/${cfg}: mutant config must declare \`\\* expect: <TLC violation line>\``);
				continue;
			}
			mutants.push({ config: cfg, expect: match[1].trim() });
		}
		specs.push({ dir: dirRel, tla, config: baseCfg, mutants });
	}
	return { specs, errors };
}

function discoverAll(tlaFilterFolders = []) {
	const errors = [];
	const byLayer = Object.fromEntries(ALL_LAYERS.map((layer) => [layer, []]));

	for (const frozen of FROZEN_EVAL_FILES) {
		if (!existsSync(join(REPO_ROOT, frozen))) {
			errors.push(`FROZEN_EVAL_FILES entry no longer exists (remove it): ${frozen}`);
		}
	}

	const allFiles = [...walk(join(REPO_ROOT, "plugins")), ...walk(join(REPO_ROOT, "test-support"))].sort();
	for (const full of allFiles) {
		const rel = relative(REPO_ROOT, full);
		if (!isTestLike(basename(full))) continue;
		const result = classify(rel);
		if (result.error !== undefined) errors.push(result.error);
		else byLayer[result.layer].push(rel);
	}

	const importCache = new Map();
	for (const layer of DETERMINISTIC_LAYERS) {
		if (layer === "python") continue;
		for (const rel of byLayer[layer]) {
			const full = join(REPO_ROOT, rel);
			const liveChain = findImportChain(full, (target) => LIVE_PROVIDER_TARGETS.has(target), importCache);
			if (liveChain !== null) {
				errors.push(
					`${rel} (${layer} layer) reaches live model provider via: ${liveChain.join(" -> ")}. ` +
						`Use a stand-in provider/model, or classify as *.eval.test.ts.`,
				);
			}
			if (!rel.startsWith("plugins/model-relay/")) {
				const relayChain = findImportChain(
					full,
					(target) => target === "plugins/model-relay/contract.ts",
					importCache,
				);
				if (relayChain !== null) {
					errors.push(`${rel} (${layer} layer) reaches model-relay via: ${relayChain.join(" -> ")}`);
				}
			}
			const source = readFileSync(full, "utf8");
			if ((layer === "unit" || layer === "property") && UNIT_FORBIDDEN_IMPORTS.test(source)) {
				errors.push(
					`${rel} (${layer} layer) uses server/browser harness (${source.match(UNIT_FORBIDDEN_IMPORTS)[0]}); ` +
						`name it *.e2e.test.ts or *.browser.test.ts.`,
				);
			}
		}
	}

	// Verify every test/support file labels its `until(...)` waits with `within(...)`.
	for (const full of allFiles) {
		const rel = relative(REPO_ROOT, full);
		if (!rel.endsWith(".ts") && !rel.endsWith(".tsx")) continue;
		const inPluginTest = /^plugins\/[^/]+\/test\//.test(rel);
		const inTestSupport = /^test-support\/[^/]+\.ts$/.test(rel);
		if (!inPluginTest && !inTestSupport) continue;
		if (FROZEN_EVAL_FILES.has(rel)) continue;
		errors.push(...findUnnamedUntils(rel, readFileSync(full, "utf8")));
	}

	const tla = discoverTla(tlaFilterFolders);
	errors.push(...tla.errors);

	return { byLayer, specs: tla.specs, errors };
}

const args = process.argv.slice(2);
const mode = args[0];

if (mode === "--tla-json") {
	const filterFolders = args
		.slice(1)
		.map((folder) => relative(REPO_ROOT, resolve(folder)).replace(/\/+$/, ""));
	const { specs, errors } = discoverAll(filterFolders);
	if (errors.length > 0) {
		for (const err of errors) console.error(`error: ${err}`);
		process.exit(1);
	}
	console.log(JSON.stringify(specs));
} else if (mode === "--list") {
	const layer = args[1];
	if (!ALL_LAYERS.includes(layer)) {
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
	const { byLayer, specs, errors } = discoverAll();
	if (errors.length > 0) {
		for (const err of errors) console.error(`error: ${err}`);
		process.exit(1);
	}
	const summary = ALL_LAYERS.map((layer) => `${layer}=${byLayer[layer].length}`).join(", ");
	const mutantCount = specs.reduce((sum, spec) => sum + spec.mutants.length, 0);
	console.log(`ok test layers: ${summary}, tla=${specs.length} specs (${mutantCount} mutants)`);
} else {
	console.error("usage: discover-tests.mjs <--verify | --list <layer> | --tla-json [spec-dir ...]>");
	process.exit(1);
}
