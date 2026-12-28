// What a repository's runs and merge policy belong to.

/** `owner/name#base`, as `@dispatch/workflow` names it. */
export const targetOf = (repository: string, base: string): string => `${repository}#${base}`;
