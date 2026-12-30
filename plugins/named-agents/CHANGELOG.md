# Changelog

## [0.4.0]

- The named agent in a session now has a page: its role, model preset, workers and full instructions, and what deleting it takes away. Before, it only offered Move and Delete.
- New ones are named `<Role> · Agent role`, so they no longer look like the session itself. Existing ones keep their name. The message box still shows the role and its workers.

## [0.3.1]

- Report post-turn Muse subscription usage to Provider Usage when its optional same-machine binding is configured. ACP answers and process cleanup do not wait for reporting.
