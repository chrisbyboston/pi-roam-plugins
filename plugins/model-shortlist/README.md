# Model Shortlist

Choose which models Pi Roam's model pickers list, instead of every model your providers offer.

Open your settings (your name at the end of the title bar) and choose **Models to pick from**, or run **Choose models to pick from…** in the command menu. Tick the models you want. Each tick is saved at once and follows you to every browser you sign in on. **List all** clears the list.

## What it changes

- Every model picker lists only the ticked models: a chat's composer, the start screen, session defaults, a new project, **Change model…** in the command menu, and [Handoff](../handoff-chat/).
- With none ticked, or none of them offered where you are, a picker lists every model.
- The model a chat already runs on stays in its picker, ticked or not.
- The list is yours alone. Other people's pickers, the models agents may use, `@` mentions of a model and chats already running are as they were.
- A new model your provider adds is not listed until you tick it.

The section lists the models of the providers signed in for the whole Pi, and of those at the place the page shows. For a provider signed in at one project only, open the settings from there, or from anything in it.

## How it works

The shortlist is a preference (`chrisbyboston.model-shortlist.models`). The plugin replaces the tokens `ModelPicker`, `ModelCommands` and `ModelChoices` with components that filter the models and draw the built-in one. Pi Roam 1.11.0 hands these replacements no built-in, so the plugin reads it from the page's `Components` registry before replacing it (`pickers.tsx`).

## Verification

```sh
./scripts/check
```
