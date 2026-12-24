// Keeps one plugin's broken button from taking the page with it: without a boundary here, a button that throws while it
// renders replaces the whole session view with an error (Pi Roam's nearest boundary is the view's).

import { reportError } from "@earendil-works/pi-roam/v1";
import { Component, type ReactNode } from "react";

type Props = { readonly id: string; readonly children: ReactNode };

/** Renders action `id`'s button, or nothing once it threw (reported). An apply mounts the page anew, so it tries again. */
export class ActionBoundary extends Component<Props, { readonly failed: boolean }> {
	override state = { failed: false };

	static getDerivedStateFromError(): { readonly failed: boolean } {
		return { failed: true };
	}

	override componentDidCatch(error: unknown): void {
		reportError(`answer-actions: action ${this.props.id} failed`, error);
	}

	override render(): ReactNode {
		return this.state.failed ? null : this.props.children;
	}
}
