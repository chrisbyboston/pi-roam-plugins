# Workflows

> Not installable from a clean checkout yet: `@dispatch/ci` and `@dispatch/workflow` are not on npm. They come with a coming Dispatch release, and the repository's `package-lock.json` gets them then.

Runs shared `@dispatch/workflow` definitions (including `@dispatch/workflow/workflows/coding.yaml`) in Pi Roam sessions on Pi Roam's single Pi Durable instance, with verified `@dispatch/ci` receipts, independent code review, target merge policies, Inbox answers for paused runs, real step subagents, and a session side pane.

## Settings

Configure **Workflows** on a place (Global or a Project). Only Admins of that place can create, edit, hide, or remove the settings; agents running in sessions can read them to run workflows, never change them.

- **Repository**: `owner/name`, checkout folder, remote (`origin`), base branch (`main`), worktrees folder outside the checkout, required CI checks, and the name of one of the host's CI profiles.
- **Merge policy**: allowed actions, and required signed CI receipts and independent reviews. It always applies to the repository and base branch above (`owner/name#base`). A missing policy means nothing merges.
- **Roles**: named agent roles (`test-lead`, `coder`, `code-reviewer`, `pr-maker`, etc.) with instructions, a model and thinking level, and an optional tools allowlist.

A run belongs to the `owner/name#base` it started with. When the settings name another one, it pauses with a message until they are set back. Stopped before that, it leaves its branch and worktree where they are. It also keeps the checkout, remote and worktrees folder it started with. The policy, required checks and trusted keys are always the current ones.

A plan without `workspace: git` needs no repository. Its agents work in the session's own folder.

## CI profiles of the host

Which program checks a commit, and whose receipts count, is decided by whoever runs Pi on the machine, not by a project's Admin. They write `chrisbyboston.workflows.json` in this Pi's config folder (`~/.config/pi/server/<name>/`), or in the device policy's folder, which wins for the same name:

```jsonc
{
  "ci": {
    "local": {
      "command": ["dispatch-ci"], // left out: dispatch-ci on PATH
      "config": "/home/me/.local/share/dispatch-ci/config.json",
      "trustedKeys": { "my-worker": ["-----BEGIN PUBLIC KEY-----\n…\n-----END PUBLIC KEY-----\n"] }
    }
  }
}
```

An edit applies at once. `pi-roam config check` reports a profile that can't be used. An agent with a shell on this machine as the same user can edit this file; the device policy's folder is the place it can't write.

## Agent Tools

Exposed under the `chrisbyboston__workflows__settings` code-mode namespace (main conversation only):

- `start` — start a predefined workflow (such as `coding`) or an agent-written workflow definition.
- `status` — inspect a run or list runs in the session.
- `message` — send a steer message to a running agent step (refused for paused runs).
- `change_plan` — replace unfinished steps based on the current plan digest.
- `stop` — stop a run, end its step subagents and tasks, and release its worktree.

## Inbox & Side Pane

- Paused runs raise a Pi Roam request (`chrisbyboston.workflows.pause`) in the Inbox. A verified person's answer goes straight to the run with no agent in between.
- Open **+ → Workflows** (or run the **Workflows** command) in a session to view each run's request, steps, exact revisions, step subagent tabs, CI receipts and evidence, review findings, and a **Stop** button. A paused run always has an answer field here, also after its Inbox question was declined or expired.
