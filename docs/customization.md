# Customization

The extension needs no setup, and everything on this page is optional.

> [!TIP]
> To change how windows look, prefer `gtk.css` to a custom style. Your apps read it too, so
> libadwaita windows, GTK 3 windows and the windows this extension rounds all keep the same
> corners. For example, a radius of 8 px:
>
> ```css
> /* ~/.config/gtk-4.0/gtk.css: libadwaita apps, and this extension */
> window.csd { --window-radius: 8px; }
> window.csd.tiled, window.csd.tiled-top, window.csd.tiled-right, window.csd.tiled-bottom,
> window.csd.tiled-left, window.csd.maximized, window.csd.fullscreen { --window-radius: 0px; }
> ```
>
> ```css
> /* ~/.config/gtk-3.0/gtk.css: GTK 3 apps */
> decoration, .titlebar { border-radius: 8px 8px 0 0; }
> .tiled decoration, .tiled-top decoration, .tiled-right decoration, .tiled-bottom decoration,
> .tiled-left decoration, .maximized decoration, .fullscreen decoration,
> .tiled .titlebar, .tiled-top .titlebar, .tiled-right .titlebar, .tiled-bottom .titlebar,
> .tiled-left .titlebar, .maximized .titlebar, .fullscreen .titlebar { border-radius: 0; }
> ```
>
> The second rule in each keeps tiled, maximized and fullscreen windows square, which
> `gtk.css` would otherwise round too. To keep libadwaita windows rounded when tiled or
> maximized, leave only `window.csd.fullscreen` in it. libadwaita then rounds them itself,
> without turning on **Round libadwaita Apps**.
>
> A custom general style replaces `gtk.css` for the extension.

Open the settings from the Extensions app, or with:

```bash
gnome-extensions prefs rounded-window-corners@ztrahmet.github.io
```

<div align="center">

| General | App Styles | A toolkit's style |
| :---: | :---: | :---: |
| <img src="../data/prefs-general.png" width="260" alt="General tab" /> | <img src="../data/prefs-app-styles.png" width="260" alt="App Styles tab" /> | <img src="../data/prefs-toolkit.png" width="260" alt="Toolkit style" /> |

</div>

- **General**: which kinds of windows are rounded, and the general style.
- **Apps**: the apps, toolkits and single windows that are never rounded, or the only ones
  that are.
- **App Styles**: windows, apps and toolkits with a style of their own.

**Reset All Settings…** at the bottom of the General tab brings everything back to how it
was installed.

## Which windows are rounded

Out of the box, every normal window and dialog is rounded, except those of libadwaita
apps, which round themselves, and windows that draw their own corners and shadow inside a
clear margin, as some Tauri, Electron and Qt apps do.

```mermaid
flowchart LR
    window([A window]) --> list{Active list}
    list -- Allowlist --> allowlisted{The window, its app<br>or toolkit on the list?}
    allowlisted -- Yes --> rounded1([Rounded])
    allowlisted -- No --> left1([Left alone])
    list -- Blocklist --> blocklisted{The window, its app<br>or toolkit on the list?}
    blocklisted -- Yes --> left2([Left alone])
    blocklisted -- No --> switch{A libadwaita or libhandy<br>app with its switch off?}
    switch -- Yes --> left3([Left alone])
    switch -- No --> rounded2([Rounded])
```

- **Round libadwaita Apps** and **Round libhandy Apps**, on the General tab, are the
  switches. libhandy apps are rounded by default, since not all of them round their own
  windows.
- The **Apps** tab holds the blocklist and the allowlist. Switching the active list keeps
  both.
- To list a single window, like a splash screen, open the menu next to the add button and
  choose **Window…**. Pick the window on the screen, or type its class and title. All
  windows of an app often share one class, so the title tells them apart, and it has to
  match exactly. Windows with the same class and title count as one. Clear the title to
  list every window of the class, which also works for an app that isn't in the app list.
- **Round Maximized and Tiled Windows** keeps the corners and outline of those windows, but
  not their shadow, as in libadwaita. The outline is always drawn inside, as there is no
  room around them. Fullscreen windows always stay square.
- **Round Overview Windows**, on by default, keeps windows rounded in the overview. Off,
  the overview shows them as their apps draw them. **Include Maximized and Tiled Windows**,
  under it, rounds those too while the overview is open, even if they are square elsewhere.

Apps are matched the way GNOME Shell matches them, by their desktop file, but a dialog
that another app opens over a window, like the file chooser, counts as that other app's.
Toolkits are recognized by the libraries an app has loaded: libadwaita, libhandy, Wine,
Chromium and Electron, Firefox and Thunderbird, Java, Qt, GTK 4 and GTK 3.

## Which style a window gets

A window takes its look from the first of these whose **Custom Style** is on:

```mermaid
flowchart LR
    own[Its own style] -- off --> app[Its app's style] -- off --> toolkit[Its toolkit's style] -- off --> general[The general style] -- off --> adw[libadwaita<br>and your gtk.css]
```

So with none of them on, a window looks like a libadwaita window, following your
`gtk.css`, light and dark, and high contrast. Styles only decide the look: a libadwaita or
libhandy app with a style of its own still needs its switch on, or a place on the
allowlist, to be rounded.

A single window gets a style of its own in the App Styles tab, the same way as it is added
to a list.

For example, say **GTK 3 Apps** has its custom style on, and you add a GTK 3 app with its
own switch left off. That app keeps the GTK 3 style, but can still hide its border its own
way.

### Custom styles

A custom style sets the **corner radius**, the **outline**'s width, color, opacity and
position, and the **shadow**. The shadow is libadwaita's, in your color, until you change its
distance, blur or opacity. Then it's a single one with your values, moved away from the light
angle. It looks the same in light, dark and high contrast.
With **Accent When Focused**, the focused window gets a 2 px outline in your accent color
instead, centered on its edge. Maximized and tiled windows keep libadwaita's look for
those states, with the shadow's color for the line around a tiled window, unless **Round
Maximized and Tiled Windows** is on. The general custom style also stops `gtk.css` from
counting.

<div align="center">

| Inside | Center | Outside |
| :---: | :---: | :---: |
| <img src="../data/outline-inside.png" width="180" alt="Inside" /> | <img src="../data/outline-center.png" width="180" alt="Center" /> | <img src="../data/outline-outside.png" width="180" alt="Outside" /> |
| As libadwaita draws it | Across the edge | Outside the edge |

</div>

## Hiding the app's border

Many apps draw a thin border of their own, just inside the window's edge. Once the corners
are rounded, it ends in the middle of the curve. **Hide App Border** chooses what happens
to it. Here, the app draws a red 1 px border:

<div align="center">

| Without the extension | Off | Extend | Clip |
| :---: | :---: | :---: | :---: |
| <img src="../data/border-none.png" width="160" alt="Without the extension" /> | <img src="../data/border-off.png" width="160" alt="Off" /> | <img src="../data/border-extend.png" width="160" alt="Extend" /> | <img src="../data/border-clip.png" width="160" alt="Clip" /> |
| Square, as the app draws it | The border stays | Painted over with the color just inside it | Cut off, so the window's edge moves in |

</div>

**Width** sets how wide the app's border is, for Extend and Clip. All but the general style
also offer **Inherit**, which does what the next of a window's styles does.

Each style sets this whether its custom switch is on or off. All but the general one start
on Inherit, except the four toolkits listed out of the box, Chromium and Electron, Firefox,
GTK 4 and GTK 3. Those start on Off: they draw little or no border, and painting over one
would stretch their content at the edges.
