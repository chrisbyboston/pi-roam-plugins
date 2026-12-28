// Web facet of chrisbyboston.workflows:
// - WorkflowsKind settings face (Admin-only edit, read-only for others).
// - WorkflowPauseRequest Inbox form.
// - Workflows side pane in a session (`SessionParts`) + command menu entry (`⌘K`).

import { AccountTreeIcon } from "@earendil-works/elanor-icons-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { type Command, command, requestForm, thingPage, useCommand } from "@earendil-works/pi-roam/v1/web";
import { SessionParts, type SideCommandsProps, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { WorkflowPauseRequest, WorkflowsKind } from "./contract.ts";
import { WorkflowsPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { PauseForm } from "./pause-form.tsx";
import { workflowsPlugin } from "./plugin.ts";
import { WorkflowsPaneView } from "./runs-pane.tsx";
import { WORKFLOWS_READ, WorkflowsMake, WorkflowsSettings } from "./settings-page.tsx";

const OpenWorkflows: Command = {
	id: workflowsPlugin.id("open-pane"),
	title: messages.message("paneTitle"),
	icon: AccountTreeIcon,
};

function WorkflowsCommands({ open }: SideCommandsProps<undefined>) {
	useCommand(OpenWorkflows, () => open(undefined));
	return null;
}

export default defineFacet((_host, self) => {
	thingPage(self, WorkflowsKind, {
		title: messages.message("kindTitle"),
		icon: AccountTreeIcon,
		views: [],
		configuration: true,
		make: { component: WorkflowsMake },
		settings: { component: WorkflowsSettings, read: WORKFLOWS_READ },
		hiddenLine: messages.message("hiddenLine"),
	});
	requestForm(self, WorkflowPauseRequest, PauseForm, {
		icon: AccountTreeIcon,
		keepDraft: true,
	});
	command(self, OpenWorkflows);
	self.contribute(SessionParts, [
		sidePart({
			token: WorkflowsPane,
			title: messages.message("paneTitle"),
			icon: AccountTreeIcon,
			component: WorkflowsPaneView,
			commands: WorkflowsCommands,
		}),
	]);
	self.contribute(Translations, messages.translations);
});
