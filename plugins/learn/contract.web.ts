// The Learn plugin's names on the page.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { plugin } from "@earendil-works/pi-roam/v1/web";

const learnWeb = plugin("chrisbyboston.learn");

/** A lesson in a pane beside a chat (`~side/chrisbyboston.learn.lesson/<session>`), a tab per lesson; none: an address without one. */
export const LessonPane = learnWeb.sidePart<SessionId | undefined>("lesson");
