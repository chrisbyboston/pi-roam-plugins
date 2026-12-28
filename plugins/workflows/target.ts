// What a repository's runs and merge policy belong to, for the worker and the settings page alike.

import type { RepositorySettings } from "./contract.ts";

/** `owner/name#base`, as `@dispatch/workflow` names it. */
export const targetOf = ({ repository, base }: Pick<RepositorySettings, "repository" | "base">): string =>
	`${repository}#${base}`;
