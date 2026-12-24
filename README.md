# pi-roam-plugins

Community plugins for [Pi Roam](https://earendil.com/), licensed under the MIT License.

## Structure

Each plugin lives in its own folder under `plugins/` with its own `plugin.json`, `plugin.ts`, facets, and docs:

```text
plugins/
  <plugin-name>/
    plugin.json
    plugin.ts
    ...
```

## Installing a plugin

From a local clone, point Pi Roam at a plugin folder:

```sh
pi-roam plugin install ./plugins/<plugin-name> --yes
```

Or copy/link it into your Pi's plugin root (`~/.config/pi/plugins/` or `~/.config/pi/server/<name>/plugins/`) and run `pi-roam apply`.

## Plugins

*(Coming soon.)*

## License

MIT — see [LICENSE](LICENSE).
