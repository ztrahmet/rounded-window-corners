#!@GJS@ -m
/**
 * Prints the look GTK gives a libadwaita window, and the files to watch for changes to it
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gsk from 'gi://Gsk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

// The window's size, which only a radius in percent depends on.
const SIZE = 1000;

// The classes GTK sets on the window. Mutter doesn't tell the Shell which edges are tiled, so all are.
const TILED = ['tiled-top', 'tiled-right', 'tiled-bottom', 'tiled-left'];
const STATES = {normal: [], tiled: TILED, maximized: [...TILED, 'maximized']};

const IMPORT = /@import\s*(?:url\(\s*)?(["']?)(.*?)\1\s*[);]/gi;

// The names to watch: the links on the way to each stylesheet, and where it ends, even if there is nothing yet.
const files = new Set();

function watchPath(path, links = 0) {
    const [, ...parts] = path.split('/');
    let name = '';
    while (parts.length > 0) {
        name += `/${parts.shift()}`;
        if (GLib.file_test(name, GLib.FileTest.IS_SYMLINK) && links < 40) {
            files.add(name);
            const parent = Gio.File.new_for_path(GLib.path_get_dirname(name));
            const target = parent.resolve_relative_path(GLib.file_read_link(name)).get_path();
            watchPath([target, ...parts].join('/'), links + 1);
            return;
        }
        if (!GLib.file_test(name, GLib.FileTest.EXISTS))
            break;
    }
    files.add(name);
}

// Follows every @import, even one GTK skips, as watching a file too many does no harm.
function watchStylesheet(file, seen = new Set()) {
    const path = file.get_path();
    if (!path || seen.has(path))
        return;
    seen.add(path);
    watchPath(path);
    let css;
    try {
        css = new TextDecoder().decode(file.load_contents(null)[1]);
    } catch {
        // Missing, or not ours to read.
        return;
    }
    for (const [,, url] of css.matchAll(IMPORT)) {
        watchStylesheet(/^[a-z][\w+.-]*:/i.test(url)
            ? Gio.File.new_for_uri(url)
            : file.get_parent().resolve_relative_path(url), seen);
    }
}

// The nodes GTK draws a part of the window's CSS box with.
function drawn(window, part) {
    const snapshot = new Gtk.Snapshot();
    snapshot[part](window.get_style_context(), 0, 0, SIZE, SIZE);
    const leaves = node => {
        if (node instanceof Gsk.ContainerNode)
            return Array.from({length: node.get_n_children()}, (_, i) => leaves(node.get_child(i))).flat();
        return node ? [node, ...leaves(node.get_child?.())] : [];
    };
    return leaves(snapshot.to_node());
}

// GTK draws colors outside sRGB as the nearest inside it.
const rgba = ({red, green, blue, alpha}) => [red, green, blue, alpha].map(v => Math.min(Math.max(v, 0), 1));

function readLook(window, state) {
    window.set_state_flags(state, true);
    // Every outline is drawn solid, as GTK draws dashes and double lines with nodes that don't tell its width.
    window.remove_css_class('rwc-solid');
    if (drawn(window, 'render_focus').length > 0)
        window.add_css_class('rwc-solid');
    const outline = drawn(window, 'render_focus').find(node => node instanceof Gsk.BorderNode);
    const background = drawn(window, 'render_background');
    const clip = background.find(node => node instanceof Gsk.RoundedClipNode);
    const [outlineWidth] = outline?.get_widths() ?? [0];
    // GTK leaves no room around a maximized window, so none of its shadow shows.
    const shadows = window.has_css_class('maximized')
        ? []
        : background.filter(node => node instanceof Gsk.OutsetShadowNode);
    return {
        radii: clip ? clip.get_clip().corner.map(corner => corner.width) : [0, 0, 0, 0],
        outlineWidth,
        outlineOffset: outline ? -outline.get_outline().bounds.origin.x - outlineWidth : 0,
        outlineColor: outline ? rgba(outline.get_colors()[0]) : [0, 0, 0, 0],
        shadow: shadows.map(node => ({
            dx: node.get_dx(),
            dy: node.get_dy(),
            blur: node.get_blur_radius(),
            spread: node.get_spread(),
            color: rgba(node.get_color()),
        })),
    };
}

function readState(window, classes) {
    window.set_css_classes(['background', 'csd', ...classes]);
    return {
        focused: readLook(window, Gtk.StateFlags.FOCUS_WITHIN),
        backdrop: readLook(window, Gtk.StateFlags.BACKDROP),
    };
}

// Given by the Shell, which knows of a change before others can read it. Portals may not be running yet at login, and
// GTK would wait for them.
const [highContrast, accent] = ARGV;
GLib.setenv('ADW_DEBUG_HIGH_CONTRAST', highContrast, true);
GLib.setenv('ADW_DEBUG_ACCENT_COLOR', accent, true);
GLib.setenv('ADW_DISABLE_PORTAL', '1', true);
GLib.setenv('GDK_DEBUG', 'no-portals', true);

watchStylesheet(Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_config_dir(), 'gtk-4.0', 'gtk.css'])));

Adw.init();
const manager = Adw.StyleManager.get_default();
// From GTK 4.24 on, @accent_color is this setting, which only a portal sets. Older versions have no such setting.
Gtk.Settings.get_default().gtk_accent_color = manager.get_accent_color_rgba();
// GTK clips a background to the corners, so one that is always there tells their radii.
const background = new Gtk.CssProvider();
background.load_from_string('* { background: white; } .rwc-solid { outline-style: solid; }');
Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), background, Gtk.STYLE_PROVIDER_PRIORITY_USER + 1);

// Never shown, so GTK doesn't draw it or use the GPU.
const window = new Adw.Window();
const readStyle = colorScheme => {
    manager.color_scheme = colorScheme;
    return Object.fromEntries(Object.entries(STATES).map(([name, classes]) => [name, readState(window, classes)]));
};
print(JSON.stringify({
    light: readStyle(Adw.ColorScheme.FORCE_LIGHT),
    dark: readStyle(Adw.ColorScheme.FORCE_DARK),
    files: [...files],
}, (_key, value) => typeof value === 'number' ? Number(value.toFixed(4)) : value));
