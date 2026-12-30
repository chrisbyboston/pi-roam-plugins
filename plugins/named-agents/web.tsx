import { contribute, defineFacet, idOf, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import {
	AutoAwesomeIcon,
	Components,
	componentOf,
	thingPage,
	useHeld,
	useMakeIn,
	useMessages,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import type { ComponentEntry } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { ModelPicker, type ModelPickerProps } from "@earendil-works/pi-roam/v1/web/providers";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	Composer,
	ComposerFooterView,
	type ComposerFooterViewProps,
	type ComposerProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type ComponentType, cloneElement, isValidElement, useMemo, useState } from "react";
import { title } from "./choices.ts";
import { Library, messages, rolesFor, type Selection, SelectionKind } from "./contract.ts";
import { enabled } from "./delegates.ts";
import { AgentSettings } from "./library.tsx";
import { opie } from "./opie.generated.ts";
import styles from "./picker.module.css";
import { type Pick, Picker } from "./picker.tsx";
import { named } from "./plugin.ts";
import { RolePage } from "./role-page.tsx";

export default defineFacet((host, self) => {
	thingPage(self, SelectionKind, {
		title: messages.message("title"),
		icon: AutoAwesomeIcon,
		views: [],
		configuration: true,
		settings: { component: RolePage },
	});
	self.contribute(Translations, messages.translations);
	preferenceSection(self, {
		name: "named-agents",
		title: messages.message("section"),
		icon: AutoAwesomeIcon,
		component: AgentSettings,
	});
	// Capture the native composer before replacing its token, as Model Shortlist does for the model picker.
	contribute(host, named.id("composer"), (part) => {
		const components = part.registry(Components);
		const wrapped = part.writable<readonly ComponentEntry[]>([]);
		part.contribute(Components, wrapped);
		part.on(components, ({ value }) => {
			const entry = value.get(Composer.name)?.value;
			if (wrapped.value.length || !entry || entry.replaces) return;
			const Native = entry.component as ComponentType<ComposerProps>;
			function WithAgents(props: ComposerProps) {
				const { footer, where } = props;
				if (
					where.session &&
					isValidElement<ComposerFooterViewProps>(footer) &&
					typeof footer.type !== "string" &&
					footer.type.name === ComposerFooterView.name
				)
					return <Conversation Native={Native} props={props} session={where.session} />;
				if (
					!where.session &&
					props.draft.startsWith("start/") &&
					isValidElement<ModelPickerProps>(footer) &&
					typeof footer.type !== "string" &&
					footer.type.name === ModelPicker.name &&
					footer.props.onChange
				)
					return <NewChat Native={Native} props={props} picker={footer.props} />;
				return <Native {...props} />;
			}
			wrapped.set([componentOf(Composer, WithAgents, { replaces: true })]);
		});
	});
});

const SELECTION = ["selection"] as const;
const badge = (role: Selection) => [title(role.profile.id), ...enabled(role).map((d) => d.label)].join(" · ");

type Wrapper = { Native: ComponentType<ComposerProps>; props: ComposerProps };
function NewChat({ Native, props, picker }: Wrapper & { picker: ModelPickerProps }) {
	const [picked, setPicked] = useState<Pick>();
	const makeIn = useMakeIn();
	const { t } = useMessages(messages);
	// Do not offer the default Antigravity setting before the person's own preference has loaded.
	const [library] = usePreference(Library);
	const ready = useHeld(MyPreferences, { key: Library.name }, ["current"]).kind === "ready";
	const agents = useMemo(() => (ready ? rolesFor(library, opie) : []), [ready, library]);
	// A model command outside this picker also changes the native choice. Never keep a stale role attached.
	const pick = picked && picked.choice === picker.value ? picked : undefined;
	const send: ComposerProps["send"] = async (parts, how, ctx, handOver) => {
		if (!pick) return props.send(parts, how, ctx, handOver);
		if (!handOver) throw new Error("A named agent needs a new chat.");
		const { choice } = pick;
		const agent = agents.find(
			(a) => a.profile.id === pick.agent.profile.id && a.profile.revision === pick.agent.profile.revision,
		);
		if (!agent) throw new Error("This agent is no longer available. Select an agent or model again.");
		if (
			!picker.models?.some(
				(r) =>
					r.provider === choice.provider &&
					r.models.some((m) => m.model === choice.model && m.thinkingLevels.includes(choice.thinking)),
			)
		)
			throw new Error("The agent’s model is no longer available. Choose another agent or model.");
		// Coding owns the selected project, folder and privacy. Delay only the message handoff, including pending uploads.
		let created: SessionId | undefined;
		await props.send(parts, how, ctx, (session) => {
			created = session;
		});
		if (!created) throw new Error("No session was created.");
		await makeIn(created, SelectionKind, { name: t("thingName", title(agent.profile.id)), input: agent }, ctx);
		handOver(created);
	};
	if (!pick && !picker.models?.some((r) => r.models.length)) return <Native {...props} send={send} />;
	return (
		<Native
			{...props}
			placeholder={pick ? `Message ${title(pick.agent.profile.id)}…` : props.placeholder}
			send={send}
			footer={<Picker agents={agents} picker={picker} pick={pick} select={setPicked} />}
		/>
	);
}

function Conversation({ Native, props, session }: Wrapper & { session: SessionId }) {
	const things = useThings(session, { kind: SelectionKind, from: "here" });
	const picked = things.kind === "ready" ? things.rows.find((r) => r.available) : undefined;
	const role = useThing(SelectionKind, session, picked && idOf(SelectionKind, picked), SELECTION);
	const main = useSessionAgent(session, ["main"]);
	const footer = props.footer;
	if (
		!picked ||
		main.kind !== "ready" ||
		main.held.data.main !== props.where.conversation ||
		!isValidElement<ComposerFooterViewProps>(footer)
	)
		return <Native {...props} />;
	return (
		<Native
			{...props}
			footer={cloneElement(footer, {
				pickers: (
					<span className={styles.badge} data-named-badge="">
						{role.kind === "ready" ? badge(role.held.data.selection) : picked.name}
					</span>
				),
			})}
		/>
	);
}
