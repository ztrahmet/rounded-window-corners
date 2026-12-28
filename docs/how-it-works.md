# How it works

Each rounded window gets one shader effect, and a small helper effect that makes room for
its shadow. Nothing in GNOME Shell is patched or replaced.

## Drawing a window

The shader draws each window in four steps:

<p align="center">
  <img src="../data/corner-steps.gif" width="480" alt="Drawing steps" />
</p>

1. **Fill.** The app's own thin border, if it draws one, is hidden.
   [Customization](customization.md#hiding-the-apps-border) shows the ways to do it.
2. **Clip.** The window is cut to its rounded shape.
3. **Shadow.** The shadow is drawn outside it.
4. **Outline.** The outline is drawn on top, in the same order GTK draws it.

An app that draws its own corners and shadow, inside a clear margin it doesn't tell mutter
about, is left as it draws itself: the shader sees that the edges of its picture are clear
and skips these steps.

The shadow is computed the way GTK's renderer computes libadwaita's, and always at its full
size, even for apps that leave no room around their window. Edges are drawn at the
screen's pixel density, so at 100% and 200% they are as crisp as libadwaita's.

The outline and shadow belong to the window itself, so the overview and the window
switcher show them too. On X11 apps, mutter's title bar is rounded with the rest of the
window, and mutter's own shadow is replaced.

## Where the look comes from

GTK itself works out the look of a libadwaita window, from libadwaita's stylesheet and
your `~/.config/gtk-4.0/gtk.css`. Light, dark, high contrast and the accent color follow the
system, and tiled and maximized windows get the rules libadwaita has for them. Mutter
doesn't say which edge a window is tiled at, so a tiled window counts as tiled at every
edge.

GNOME Shell can't load GTK, so a small process does this and ends, in a fraction of a
second. It runs when the extension is turned on, and when `gtk.css`, a file it imports, the
contrast or the accent color changes. It shows no window and doesn't use the GPU. The last
look is kept, so windows have it at once after you log in or unlock. If GTK can't be
started, a built-in copy of libadwaita's look is used instead.

A [custom style](customization.md#which-style-a-window-gets) replaces all of this with
values from the settings.

## Maximized, tiled and fullscreen

By default, maximized, tiled and fullscreen windows are left square, as libadwaita leaves
its own. As in libadwaita, a window's look changes with the app's next picture, not the
moment its state changes, so there is no flash of the wrong corners.

At a radius of 0, a window keeps its outline and shadow, as libadwaita's do.

## Limits

- A dashed, dotted or double outline in `gtk.css` is drawn as a solid line. A radius in
  percent counts from a window of 1000 × 1000 px.
- `gtk.css` and high contrast are followed only if the Shell finds GNOME's `gjs` command,
  which NixOS doesn't put on the `PATH`.
- An app that draws larger corners than the radius keeps its own corners. For GTK apps,
  give them the same radius in `gtk.css`, as the tip in [Customization](customization.md)
  shows.
- What an app draws past its window's edge, as some do with menus in small windows, is cut
  off there.
- Toolkits are recognized by the libraries an app has loaded, which Linux hides for apps
  that guard their memory. Their windows are still rounded, but toolkit lists and styles
  don't apply to them.
- Rounded windows are slightly blurred in the overview
  ([#2](https://github.com/ztrahmet/rounded-window-corners/issues/2)) and, at fractional
  scales, everywhere ([#20](https://github.com/ztrahmet/rounded-window-corners/issues/20)),
  unless **Keep Windows Sharp** is on. Both come from mutter and are tracked upstream.
- Mutter doesn't hide a window with an effect or let it hide what's behind it, so a covered
  rounded window, and any window behind a rounded one, still draws whenever its app or what
  covers it does.

## Performance

A rounded window is drawn through a buffer the size of the window and its shadow. On an
integrated GPU this takes one to two milliseconds per frame, even for a window that
repaints all the time, so apps stay as smooth as without the extension.

Maximized and fullscreen windows are drawn as without the extension while they are left
square.

## Turning it off

Everything the extension sets up is removed when it's turned off. GNOME turns extensions
off while the screen is locked, so everything is set up again after unlocking.
