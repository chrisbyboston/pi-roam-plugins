// Web facet for Answer Actions: serves the `AnswerActions` registry and owns the single
// `AnswerFoot` replacement so multiple plugins can place buttons beside Copy cleanly.

import { defineFacet, type SessionId } from "@earendil-works/pi-roam/v1";
import { Components, componentOf, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { AnswerFoot, type AnswerFootProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { composeAnswerActions } from "./compose.ts";
import { type AnswerAction, AnswerActions } from "./contract.web.ts";

const ANSWER_KEY_PATTERN = /^a:(\d+)$/;

function parseTimestamp(key: string): number | undefined {
	const match = ANSWER_KEY_PATTERN.exec(key);
	if (match === null) return undefined;
	const value = Number(match[1]);
	return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export default defineFacet((host, self) => {
	host.serve(AnswerActions, { compose: composeAnswerActions });
	self.contribute(Components, [componentOf(AnswerFoot, AnswerActionsFoot, { replaces: true })]);
});

function AnswerActionsFoot(props: AnswerFootProps) {
	const { BuiltIn, copy, answer, time, quote, arrived } = props;
	const route = useRoute();
	const actions = (useRegistry(AnswerActions) ?? []) as readonly AnswerAction[];

	if (actions.length === 0) {
		return <BuiltIn {...props} />;
	}

	const session =
		(route.kind === "target" || route.kind === "at") && route.target.kind === "workspace"
			? (route.target.workspace as SessionId)
			: undefined;
	const timestamp = parseTimestamp(answer.key);

	const extra = actions.map(({ id, component: Action }) => (
		<Action arrived={arrived} answer={answer} key={id} quote={quote} session={session} time={time} timestamp={timestamp} />
	));

	return (
		<BuiltIn
			{...props}
			copy={
				<>
					{copy}
					{extra}
				</>
			}
		/>
	);
}
