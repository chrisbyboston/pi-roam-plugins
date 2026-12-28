// The Todos plugin's web facet: the app, its Home tile, and on every page the quick box with its button and its key.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	appView,
	type Command,
	command,
	pageHold,
	TaskAltIcon,
	useCommand,
	workspacePage,
} from "@earendil-works/pi-roam/v1/web";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { closeModalRoute, modalRouteView, openModalRoute, useModalRouteView } from "@earendil-works/pi-roam/v1/web/kit";
import { TodosApp, TodosPlace } from "./contract.ts";
import { QuickRoute } from "./contract.web.ts";
import { TodosTile } from "./home-tile.tsx";
import { messages } from "./messages.ts";
import { todosPlugin } from "./plugin.ts";
import { QuickBox } from "./quick-box.tsx";
import { TodosAppView } from "./todos-app.tsx";
import { TodosChip } from "./todos-chip.tsx";

const NewTodo: Command = {
	id: todosPlugin.id("new"),
	title: messages.message("command"),
	searchTerms: [messages.message("app"), messages.message("searchTask"), messages.message("searchReminder")],
	icon: TaskAltIcon,
	keys: ["mod+j"],
};

export default defineFacet((_host, self) => {
	workspacePage(self, TodosPlace, { title: messages.message("app"), icon: TaskAltIcon });
	appView(self, { id: TodosApp, title: messages.message("app"), icon: TaskAltIcon, component: TodosAppView });
	modalRouteView(self, { id: QuickRoute, component: QuickBox });
	homePart(self, { slot: "tile", part: todosPlugin.id("tile"), component: TodosTile });
	command(self, NewTodo);
	pageHold(self, TodosHold);
	self.contribute(Translations, messages.translations);
});

/** The key opens the quick box, and closes it again. */
function TodosHold() {
	const over = useModalRouteView();
	const open = over.kind === "modal-route" && over.modalRoute.id === QuickRoute;
	useCommand(NewTodo, () => (open ? closeModalRoute() : openModalRoute(QuickRoute)));
	return <TodosChip />;
}
