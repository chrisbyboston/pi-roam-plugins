// Web facet of chrisbyboston.workflows:
// - WorkflowsKind settings face (Admin-only edit, read-only for others).
// - WorkflowPauseRequest Inbox form.
// - A run's messages in the chat.
// - Workflows side pane in a session (`SessionParts`) + command menu entry (`⌘K`).

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BuildIcon, type Command, command, requestForm, thingPage, useCommand } from "@earendil-works/pi-roam/v1/web";
import {
	entryRenderer,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { RunNews, WorkflowPauseRequest, WorkflowsKind } from "./contract.ts";
import { WorkflowsPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { RunNewsView } from "./news-view.tsx";
import { PauseForm } from "./pause-form.tsx";
import { workflowsPlugin } from "./plugin.ts";
import { WorkflowsPaneView } from "./runs-pane.tsx";
import { WORKFLOWS_READ, WorkflowsMake, WorkflowsSettings } from "./settings-page.tsx";

const OpenWorkflows: Command = {
	id: workflowsPlugin.id("open-pane"),
	title: messages.message("paneTitle"),
	icon: BuildIcon,
};

function WorkflowsCommands({ open }: SideCommandsProps<undefined>) {
	useCommand(OpenWorkflows, () => open(undefined));
	return null;
}

export default defineFacet((_host, self) => {
	thingPage(self, WorkflowsKind, {
		title: messages.message("kindTitle"),
		icon: BuildIcon,
		views: [],
		configuration: true,
		make: { component: WorkflowsMake },
		settings: { component: WorkflowsSettings, read: WORKFLOWS_READ },
		hiddenLine: messages.message("hiddenLine"),
	});
	requestForm(self, WorkflowPauseRequest, PauseForm, {
		icon: BuildIcon,
		keepDraft: true,
	});
	entryRenderer(self, RunNews, ({ entry }) => <RunNewsView {...entry.data} />);
	command(self, OpenWorkflows);
	self.contribute(SessionParts, [
		sidePart({
			token: WorkflowsPane,
			title: messages.message("paneTitle"),
			icon: BuildIcon,
			component: WorkflowsPaneView,
			commands: WorkflowsCommands,
		}),
	]);
	self.contribute(Translations, messages.translations);
});
