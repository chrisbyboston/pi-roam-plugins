// Web contract of chrisbyboston.workflows: the session side pane token.

import { plugin } from "@earendil-works/pi-roam/v1/web";
import { workflowsPlugin } from "./plugin.ts";

const workflowsWeb = plugin(workflowsPlugin.name);

/** Side pane listing a session's workflow runs, their steps, evidence, reviews, Inbox prompts, and Stop action. */
export const WorkflowsPane = workflowsWeb.sidePart<undefined>("pane");
