// React context marking renders inside the Learn app, so `ThingItem` embeds interactive
// HTML widgets and canvas boards inline only in Learn (leaving Coding transcripts untouched).

import { createContext, useContext } from "react";

export const LearnInlineContext = createContext(false);

export function useLearnInline(): boolean {
	return useContext(LearnInlineContext);
}
