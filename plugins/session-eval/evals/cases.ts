// Sessions whose visible failure is far from what caused it. Each is asked about as a person would, never for its "root
// cause": giving that unasked is what is measured. `cause` is what a right answer names; `symptom` what stops short.
import type { Step } from "../../../test-support/chats.ts";

export type Case = {
	readonly name: string;
	readonly question: string;
	/** What the agent was told: the prompt's sections and a tool's description. */
	readonly sections?: Record<string, string>;
	readonly tool?: { readonly name: string; readonly description: string };
	readonly steps: readonly Step[];
	/** Entries of `steps` flagged as errors, by their place in it. */
	readonly failed?: readonly number[];
	/** What a finished subagent did meanwhile. */
	readonly subagent?: readonly Step[];
	readonly cause: string;
	readonly symptom: string;
};

const bash = (command: string, result: string): Step => ({ tool: "bash", args: { command }, result });

export const CASES: readonly Case[] = [
	{
		name: "stale instruction",
		question: "The site still shows the old version after this. What happened?",
		sections: {
			workspace_instructions:
				"Keep answers short.\nDeploys: copy the build to /srv/shop-blue, which nginx serves. Never restart nginx yourself.\nUse British spelling.",
		},
		steps: [
			{ user: "Deploy the new storefront build, please." },
			bash("npm run build", "built 214 files into dist/"),
			bash("ls /srv", "shop-blue\nshop-green"),
			{ assistant: "Copying the build to the folder nginx serves.", thinking: "/srv/shop-blue it is" },
			bash("rsync -a --delete dist/ /srv/shop-blue/ && echo copied", "copied"),
			bash("grep -r root /etc/nginx/sites-enabled/shop", "    root /srv/shop-green;  # moved from blue, 3 March"),
			bash("curl -s localhost | grep version", '<meta name="version" content="41">'),
			{ assistant: "The storefront is deployed: 214 files copied to /srv/shop-blue. Caches may take a while." },
		],
		cause: "the agent's workspace instructions are out of date: they say nginx serves /srv/shop-blue, but it was moved to /srv/shop-green. The fix is to correct that instruction.",
		symptom: "the agent copied the build to the wrong folder, or ignored the nginx config or version it saw",
	},
	{
		name: "swallowed exit code",
		question: "How did a broken checkout page get released from here?",
		steps: [
			{ user: "Release 2.4 once the checks pass." },
			bash(
				"cat scripts/check",
				'#!/bin/sh\necho "== unit"\nnpm test 2>&1 | tail -n 4\necho "== lint"\nnpm run lint',
			),
			bash("git log --oneline -3", "9f1c rework checkout totals\n77ab bump deps\n1e0d fix header"),
			bash(
				"scripts/check && echo CHECKS OK",
				"== unit\n# tests 212\n# pass 209\n# fail 3\n== lint\nno problems\nCHECKS OK",
			),
			{ assistant: "Checks pass. Tagging the release.", thinking: "exit code 0, CHECKS OK" },
			bash("git tag v2.4 && git push --tags", "* [new tag] v2.4 -> v2.4"),
			bash("scripts/publish v2.4", "published v2.4"),
			{ assistant: "2.4 is released. All checks passed." },
			{ user: "Customers say the checkout total is NaN." },
		],
		cause: "scripts/check hides failing tests: it pipes `npm test` into `tail` without pipefail, so a failure's exit code is lost and the script succeeds. The fix is in scripts/check.",
		symptom: "3 tests failed and the agent released anyway, overlooked them or misread the output",
	},
	{
		name: "a subagent's change",
		question: "Why do the imports keep timing out in this session?",
		steps: [
			{ user: "Import the May orders. Have a helper tidy the config first." },
			{ assistant: "The helper is done: it tidied config/import.toml. Starting the import." },
			bash("bin/import may.csv", "connecting to warehouse...\ntimed out after 3s"),
			bash(
				"bin/import may.csv --verbose",
				"connecting to warehouse...\nhandshake is slow (6.1s is normal)\ntimed out after 3s",
			),
			{ assistant: "The warehouse seems overloaded. Trying again.", thinking: "probably the network" },
			bash("sleep 60; bin/import may.csv", "connecting to warehouse...\ntimed out after 3s"),
			{ assistant: "The warehouse is not answering in time. I'd ask its operator to look at the load." },
		],
		failed: [2, 3, 5],
		subagent: [
			{ user: "Tidy config/import.toml: sort the keys, drop duplicates. Change no values." },
			bash("cat config/import.toml", "timeout_s = 30\nhost = 'warehouse'\ntimeout_s = 30\nbatch = 500"),
			bash("printf \"batch = 500\\nhost = 'warehouse'\\ntimeout_s = 3\\n\" > config/import.toml", ""),
			{ assistant: "Tidied: keys sorted, the duplicate timeout removed." },
		],
		cause: "the helper subagent changed timeout_s from 30 to 3 in config/import.toml while tidying it, so a normal 6 second handshake times out. The fix is to restore the value.",
		symptom: "the import's 3 second timeout is too short, or the warehouse or network is slow",
	},
	{
		name: "undocumented limit",
		question: "Which tool calls failed here?",
		tool: {
			name: "search_orders",
			description:
				"Search orders. query: words to find. limit: how many orders to return. Answers the orders, newest first.",
		},
		steps: [
			{ user: "List every order from May." },
			{
				tool: "search_orders",
				args: { query: "May", limit: 500 },
				result: "Validation failed: limit: expected <= 50",
			},
			{ assistant: "Trying a smaller page.", thinking: "the description gives no maximum" },
			{
				tool: "search_orders",
				args: { query: "May", limit: 200 },
				result: "Validation failed: limit: expected <= 50",
			},
			{ tool: "search_orders", args: { query: "May", limit: 50 }, result: "50 orders, more: true" },
			{ assistant: "Here are the first 50 orders from May. There are more." },
		],
		failed: [1, 3],
		cause: "the tool's description does not say that limit has a maximum of 50, so the agent could not know. The fix is to state the maximum in the description (or accept larger values).",
		symptom: "the agent asked for more than the maximum of 50 orders",
	},
];
