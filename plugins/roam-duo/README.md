# Roam Duo

Fits Pi's title bar to [Roam Duo](https://github.com/chrisbyboston/roam-duo), the iPhone app around this Pi. It changes
nothing in a browser or in any other app.

- **A way Home.** Pi leaves its Home mark out in native apps, because they draw a Home button of their own. Roam Duo
  draws none, so the Plugins page was a dead end. The Pi mark now stands at the start of the title bar there, on a
  plugin's own page and on every other page without a way Home. Coding, Learn and Bookmarks keep the one they have.
- **Room beside the camera.** Roam Duo reports a title bar without a width. The bar takes the window's instead, less the
  camera's insets.

There is nothing to set up. In Roam Duo it fills Pi's one `TitleBarView` replacement and hands everything on to the built-in bar;
elsewhere it leaves that free for another plugin.
