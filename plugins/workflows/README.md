# Workflows

> Not installable from a clean checkout yet: `@dispatch/ci` and `@dispatch/workflow` are not on npm. They come with a coming Dispatch release, and the repository's `package-lock.json` gets them then.

Runs shared `@dispatch/workflow` definitions (including `@dispatch/workflow/workflows/coding.yaml`) in Pi Roam sessions on Pi Roam's single Pi Durable instance, with verified `@dispatch/ci` receipts, independent code review, target merge policies, Inbox answers for paused runs, real step subagents, and a session side pane.

## Set it up

You need Linux with `bwrap` and `git`, Node.js 24.22.1 or later, `gh` signed in as the user Pi runs as, and push access to the repository.

**1. Install the plugin** (once the two packages are published):

```sh
pi-roam plugin install ./plugins/workflows --yes
```

**2. Make a CI worker.** The repository needs an executable `./scripts/check`. Tools the check needs beyond those in `/usr`, such as another Node.js, go into `tools` (see the `@dispatch/ci` README).

```sh
npm install --global @dispatch/ci     # once it is published; until then set ciCommand in step 3 to its cli.js
mkdir -p ~/.local/share/workflows-ci && cd ~/.local/share/workflows-ci
dispatch-ci keygen --out worker.key   # prints publicKeyPem, for step 3
cat > config.json <<'END'
{
  "worker": "my-worker",
  "state": "./state",
  "keyFile": "./worker.key",
  "repositories": [{ "name": "owner/app", "check": "./scripts/check" }],
  "tools": {},
  "timeoutMs": 600000,
  "maxAttempts": 2
}
END
```

**3. Offer the repository on this host.** Write `chrisbyboston.workflows.json` in this Pi's config folder, `~/.config/pi/server/<name>/`:

```jsonc
{
  "repositories": {
    "app": {
      "repository": "owner/app",
      "checkout": "/home/me/src/app",
      "remote": "origin", // left out: origin
      "worktrees": "/home/me/workflow-runs", // outside the checkout
      "ciCommand": ["dispatch-ci"], // left out: dispatch-ci on PATH
      "ciConfig": "/home/me/.local/share/workflows-ci/config.json",
      "trustedKeys": { "my-worker": ["-----BEGIN PUBLIC KEY-----\n…\n-----END PUBLIC KEY-----\n"] }
    }
  }
}
```

An edit applies at once. `pi-roam config check` reports a profile that can't be used.

**4. Add the settings.** Open the Settings of a project, or of Global, choose **New here**, then **Workflows**, then **Make**. Each part has a **Save** of its own:

- **Repository**: pick `app (owner/app)`, the base branch and the required checks (`./scripts/check`).
- **Merge policy**: without one, nothing merges. For `coding`:

  ```json
  {
    "allows": ["repo.merge"],
    "requires": [{ "receipt": "ci.qualify" }, { "review": "code-reviewer", "independent": true }]
  }
  ```

- **Roles**: `coding` needs `test-lead`, `coder`, `code-reviewer` and `pr-maker`, each with a model. The tools field takes names such as `read, edit, write, bash`; left blank, a role gets them all. `pr-maker` pushes the branch and opens the pull request, so say so in its instructions.

**5. Run it.** In a session of that project, ask: *Run the coding workflow: add a seat limit.* The session needs no folder of its own. Open **+ → Workflows** to follow it. When it pauses, the chat shows its question. When it finishes or is stopped, the agent gets a message and tells you. For plain requests to start the workflow too, add an **Instructions** text there that says so.

## Who decides what

- **Whoever runs Pi on the machine** writes the host file: the folders Git runs in, the CI command and the trusted keys. All of that runs as Pi's user. The device policy's folder can hold the file too, and wins for the same name. An agent with a shell as the same user can edit the file in the Pi's own folder, but not that one.
- **A place's Admins** pick a repository, base branch, required checks, policy and roles. Agents can never change them.
- **The merge policy belongs to one target**, such as `owner/app#main`. Saving another repository or base branch removes it, unless a new policy comes with it.

A run belongs to the target it started with. When the settings name another one, it pauses with a message until they are set back. Stopped before that, it leaves its branch and worktree where they are. It also keeps the checkout, remote and worktrees folder it started with. The policy, required checks and trusted keys are always the current ones.

A plan without `workspace: git` needs no repository. Its agents work in the session's own folder.

## Agent Tools

Exposed under the `chrisbyboston__workflows__settings` code-mode namespace (main conversation only):

- `start` — start a predefined workflow (such as `coding`) or an agent-written workflow definition.
- `status` — inspect a run or list runs in the session.
- `message` — send a steer message to a running agent step (refused for paused runs).
- `change_plan` — replace unfinished steps based on the current plan digest.
- `stop` — stop a run, end its step subagents and tasks, and release its worktree.

## Inbox & Side Pane

- Paused runs raise a Pi Roam request (`chrisbyboston.workflows.pause`) in the Inbox. A verified person's answer goes straight to the run with no agent in between. The question goes away when the run moves on without it.
- Open **+ → Workflows** (or run the **Workflows** command) in a session to view each run's request, steps, exact revisions, step subagent tabs, CI receipts and evidence, review findings, and a **Stop** button. A paused run always has an answer field here, also after its Inbox question was declined or expired.
