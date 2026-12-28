// The two apps are independently installable. Use the workspace on the current page, not the first project by name.
import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { homePath, navigate, useLinks, usePageView, useRolePlaces, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { TodosApp } from "./contract.ts";

const INFO = ["info"] as const;
const CONTAINERS = { containers: true } as const;

/** Undefined while loading, null when a guest needs to open a project first. Read access suffices to list its items. */
export function useOwnPlace(): WorkspaceId | null | undefined {
	const pi = useWorkspace(PI_WORKSPACE, INFO);
	const page = usePageView();
	const places = useRolePlaces(PI_WORKSPACE, CONTAINERS);
	if (pi.kind === "loading") return undefined;
	if (pi.kind !== "ready") return null;
	if (pi.held.data.info.present) return PI_WORKSPACE;
	if (page.kind === "loading") return undefined;
	if (page.kind !== "app" && page.kind !== "target") return null;
	if (page.target !== undefined) {
		const project = page.path.findLast((row) => row.kind === Project.name);
		return project?.present ? project.workspace : null;
	}
	// A bare app link gives no destination. Never guess between projects, including read-only ones.
	if (places.kind === "loading") return undefined;
	const projects = places.kind === "ready" ? places.rows.filter((row) => row.kind === Project.name) : [];
	return projects.length === 1 ? projects[0]!.workspace : null;
}

/** A tile needs an internal arrival path, not an href prefixed by a framing host's LinkBase. */
export function useStartPath() {
	const place = useOwnPlace();
	return place != null && place !== PI_WORKSPACE
		? `/at/w/${encodeURIComponent(place)}?app=${TodosApp}`
		: homePath([], TodosApp);
}

/** New and Back stay in the project even before its first item has been created. */
export function useOpenStart() {
	const place = useOwnPlace();
	const links = useLinks();
	return () => {
		if (place != null && place !== PI_WORKSPACE)
			links.open({ kind: "workspace", workspace: place }, { kind: "app", app: TodosApp });
		else navigate(homePath([], TodosApp));
	};
}
