# Learn

A chat app for Pi Roam that teaches any subject, concept or repository, with interactive visuals in line with the words.

For guests, Learn follows the project open in Coding. Drafts stay with that project. If you have more than one
project, open the intended one in Coding before opening Learn. Viewers can list shared items without being able to create them.

## What it adds

- **Learn app** (`chrisbyboston.learn.app`): a tile beside **Coding** on Home. It opens on "What do you want to learn?", beside a sidebar of its lessons, whose rows are Coding's own (`RailRowView`).
- **Learn workspace** (`chrisbyboston.learn.library`): holds every lesson, apart from Coding's sessions, and is hidden from Coding's sidebar. Search still finds lessons. It is in Global; a guest, who has a role in a project and none in Global, has one of their own in that project, shared with whoever else is in it.
- **Visual tutor** (`chrisbyboston.learn.tutor`): marks a session as a lesson. While a session holds one, its agent's prompt asks for visuals first, short words around them, and a short title.
- **What a lesson names opens beside it**: a file, an answer's steps or another thing shows in a pane at the right, on a phone as a page over the lesson. The tutor works in the folder of the repository it teaches, so its files are found.
- **Learn under every answer** (through [`answer-actions`](../answer-actions/)): in any chat, a press opens a lesson about that answer in a pane at the right, on a phone as a tab. See below.
- **Inline visuals**: a widget or board the tutor opens shows in the transcript, in Learn only. A widget is as tall as its content.
- **One message for a failed answer**, with **Switch model** and **Try again**, in place of the provider's raw errors.

## Learn beside a chat

- The lesson starts at once, on the chat's model and in its folder. Its context is the chat up to that answer, a long chat shortened before the answer is, its tool output first (`answer-lesson.ts`, `MAX_CHAT_LENGTH`). The chat itself gets nothing.
- Learn pressed again under the same answer opens the lesson it has, unless that was archived or deleted.
- It is in the Learn app too. It is private, as it holds the chat's words.
- What the lesson opens (a file, its steps) covers it in the pane, with Back.
- Under a subagent's answer the lesson is about the subagent's conversation. In a lesson there is no Learn button.

Home has room for one tile beside Coding: with `pi.onboarding` on, its **Show me around** may take it.

## What it relies on

A widget's height comes through the message channel of `pi.html-widgets`' frames, which is not a public contract (`fit-height.ts`). If it changes, widgets fall back to a fixed height.
