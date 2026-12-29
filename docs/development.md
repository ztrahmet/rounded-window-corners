# Development

There is no build step: the source tree is the extension. A symlink and the compiled
settings schema are the whole install.

## Layout

| Path | What's there |
| --- | --- |
| `extension.js`, `prefs.js` | The entry points |
| `lib/` | The extension itself. The style math has no GNOME imports, so the unit tests run it under Node. |
| `prefs/` | The pages of the preferences window |
| `tools/` | The helper that has GTK compute the look of libadwaita's windows |
| `schemas/`, `po/` | The settings and the translations |
| `tests/`, `scripts/`, `data/` | Tests, packaging and images, not shipped |

## Running it

Try changes in a nested GNOME Shell with its own config, so a crash doesn't take your
session with it. `--devkit` shows it in a window, and needs mutter's devkit
(`mutter-devkit` on Fedora):

```bash
ROOT=/tmp/rwc-dev
mkdir -p $ROOT/{config,cache,data/gnome-shell/extensions}
./scripts/compile.sh
ln -sfn "$PWD" $ROOT/data/gnome-shell/extensions/rounded-window-corners@ztrahmet.github.io

XDG_CONFIG_HOME=$ROOT/config XDG_DATA_HOME=$ROOT/data XDG_CACHE_HOME=$ROOT/cache \
dbus-run-session -- bash -c '
  gsettings set org.gnome.shell disable-user-extensions false
  gsettings set org.gnome.shell enabled-extensions "[\"rounded-window-corners@ztrahmet.github.io\"]"
  gnome-shell --devkit --wayland-display=rwc-test
'
```

Start apps in it with `WAYLAND_DISPLAY=rwc-test`. For scripts, use
`--headless --virtual-monitor 1400x900` instead of `--devkit`.

> [!NOTE]
> `./scripts/compile.sh` compiles the settings schema and the translations into the source
> tree. Run it again after changing either.

## Tests

The unit tests cover the shadow math and the custom style:

```bash
./tests/unit/run.sh
```

The integration tests run a real headless GNOME Shell in a Fedora container. They open
Wayland, Xwayland and libadwaita windows, check what the extension does with them under
every setting, and open the preferences:

```bash
podman build -f tests/integration/Containerfile -t rwc-test tests/integration/
podman run --rm --privileged --user 0 -v "$PWD:/src:ro,z" -v "$PWD/tests:/tests:ro,z" \
    rwc-test /tests/integration/entrypoint.sh
```

`--privileged` is for the screenshots that many checks read, as not every system allows them without it.

CI runs the unit tests on every push. The integration tests run on every push that changes
more than the docs and images, and weekly, to catch changes to libadwaita's window style.

To see what the helper prints for your own `gtk.css`, without high contrast and with a blue
accent:

```bash
gjs -m tools/window-style.js 0 blue
```

## Translations

After changing the text in the preferences, update the template and every translation:

```bash
./scripts/update-translations.sh
```

Then translate the new and changed strings, following the terms and punctuation GNOME's own
translations use for each language, and check them:

```bash
./scripts/compile.sh
```

A new language starts from the template:

```bash
msginit -i po/rounded-window-corners@ztrahmet.github.io.pot -l <language> -o po/<language>.po
```

## Packaging

```bash
./scripts/package.sh
```

This builds the upload archive into `dist/`, with the translations compiled, and stops if
a translation's placeholders don't match the English text. The icon and screenshot in
`data/` are uploaded separately on the extensions.gnome.org form.

To regenerate the icon:

```bash
magick -background none data/icon.svg -resize 128x128 -depth 8 -strip PNG32:data/icon.png
```
