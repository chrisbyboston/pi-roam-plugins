# Learn

A chat app for Pi Roam that teaches any subject, concept or repository, with interactive visuals in line with the words.

## What it adds

- **Learn app** (`chrisbyboston.learn.app`): a tile beside **Coding** on Home. It opens on "What do you want to learn?", beside a sidebar of its lessons, whose rows are Coding's own (`RailRowView`).
- **Learn workspace** (`chrisbyboston.learn.library`): holds every lesson, apart from Coding's sessions, and is hidden from Coding's sidebar. Search still finds lessons.
- **Visual tutor** (`chrisbyboston.learn.tutor`): marks a session as a lesson. While a session holds one, its agent's prompt asks for visuals first, short words around them, and a short title.
- **What a lesson names opens beside it**: a file, an answer's steps or another thing shows in a pane at the right, on a phone as a page over the lesson. The tutor works in the folder of the repository it teaches, so its files are found.
- **Inline visuals**: a widget or board the tutor opens shows in the transcript, in Learn only. A widget is as tall as its content.
- **One message for a failed answer**, with **Switch model** and **Try again**, in place of the provider's raw errors.

Home has room for one tile beside Coding: with `pi.onboarding` on, its **Show me around** may take it.

## What it relies on

A widget's height comes through the message channel of `pi.html-widgets`' frames, which is not a public contract (`fit-height.ts`). If it changes, widgets fall back to a fixed height.
