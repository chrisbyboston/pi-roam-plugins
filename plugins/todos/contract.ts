// What the server and the page share: the app, and the place its todos are in. A todo is an ordinary session there; done
// is archived.

import { editor, obj } from "@earendil-works/pi-roam/v1";
import { todosPlugin } from "./plugin.ts";

export const TodosApp = todosPlugin.app("app");

/** The place holding the todos, apart from Coding's sessions, with instructions of its own. */
export const TodosPlace = todosPlugin.workspace("place", {
	leaf: false,
	make: { atLeast: editor, for: "people" },
	input: obj({}),
});
