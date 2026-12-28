# Workflows

Runs shared `@dispatch/workflow` definitions (including `@dispatch/workflow/workflows/coding.yaml`) in Pi Roam sessions on Pi Roam's single Pi Durable instance, with verified `@dispatch/ci` receipts, independent code review, target merge policies, Inbox answers for paused runs, real step subagents, and a session side pane.

## Settings

Configure **Workflows** on a place (Global or a Project). Only Admins of that place can create, edit, hide, or remove the settings; agents running in sessions can read them to run workflows, never change them.

- **Repository**: `owner/name`, checkout folder, remote (`origin`), base branch (`main`), worktrees folder outside the checkout, required CI checks, `dispatch-ci` config path, optional `dispatch-ci` command argv, and trusted CI worker Ed25519 public keys.
- **Merge policy**: target, allowed actions, and required signed CI receipts and independent reviews. A missing policy means nothing merges.
- **Roles**: named agent roles (`test-lead`, `coder`, `code-reviewer`, `pr-maker`, etc.) with instructions, a model and thinking level, and an optional tools allowlist.

## Agent Tools

Exposed under the `chrisbyboston__workflows__settings` code-mode namespace (main conversation only):

- `start` — start a predefined workflow (such as `coding`) or an agent-written workflow definition.
- `status` — inspect a run or list runs in the session.
- `message` — send a steer message to a running agent step (refused for paused runs).
- `change_plan` — replace unfinished steps based on the current plan digest.
- `stop` — stop a run, end its step subagents and tasks, and release its worktree.

## Inbox & Side Pane

- Paused runs raise a Pi Roam request (`chrisbyboston.workflows.pause`) in the Inbox. A verified person's answer goes straight to the run with no agent in between.
- Open **+ → Workflows** (or run the **Workflows** command) in a session to view each run's request, steps, exact revisions, step subagent tabs, CI receipts and evidence, review findings, pending Inbox questions, and a **Stop** button.
