// What the plugin's two worker parts share: the settings part says how long a command may be quiet, the commands part
// reads it.

import { watchdogPlugin } from "./plugin.ts";

/**
 * Seconds a command may print nothing before people are warned, live: the settings in effect here, else (no settings
 * thing held) `DEFAULT_QUIET_AFTER`. `worker.ts` serves it, the settings part contributes to it.
 */
export const QuietAfterHere = watchdogPlugin.registry<number, number>("quiet-after", { version: 1 });
