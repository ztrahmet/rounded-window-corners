/**
 * Window style from libadwaita and gtk.css
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {FALLBACK_CSS, parseStylesheet, readWindowStyle, stripComments} from './cssParse.js';
import {compileStyle} from './shadowProfile.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const IMPORT = /@import\s+(?:url\(\s*)?["']?([^"')\s]+)["']?\s*\)?\s*;/g;

// From adw_accent_color_to_rgba().
const ACCENT_COLORS = new Map([
    [St.SystemAccentColor.BLUE, '#3584e4'],
    [St.SystemAccentColor.TEAL, '#2190a4'],
    [St.SystemAccentColor.GREEN, '#3a944a'],
    [St.SystemAccentColor.YELLOW, '#c88800'],
    [St.SystemAccentColor.ORANGE, '#ed5b00'],
    [St.SystemAccentColor.RED, '#e62d42'],
    [St.SystemAccentColor.PINK, '#d56199'],
    [St.SystemAccentColor.PURPLE, '#9141ac'],
    [St.SystemAccentColor.SLATE, '#6f8396'],
]);

/**
 * @returns {string} The desktop's accent color, as CSS.
 */
export function accentColor() {
    return ACCENT_COLORS.get(St.Settings.get().accentColor);
}

// GTK looks color names up with Pango.
function colorName(name) {
    const color = new Pango.Color();
    const [found, alpha] = color.parse_with_alpha(name);
    return found ? [color.red / 65535, color.green / 65535, color.blue / 65535, alpha / 65535] : null;
}

export class StyleResolver {
    /**
     * @param {string} extensionPath
     * @param {function(): void} onChanged - Called when the style changes.
     */
    constructor(extensionPath, onChanged) {
        this._probeScript = GLib.build_filenamev([extensionPath, 'tools', 'adw-probe.js']);
        this._onChanged = onChanged;
        this._cancellable = new Gio.Cancellable();
        this._userCss = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_config_dir(), 'gtk-4.0', 'gtk.css']));
        // None until libadwaita's stylesheet and gtk.css are read, each parsed once.
        this.style = null;
        this._sheets = null;
        this._libadwaita = null;
        this._serial = 0;
        this._monitors = [];

        const update = () => this._update();
        this._settings = St.Settings.get();
        this._settings.connectObject('notify::color-scheme', update,
            'notify::high-contrast', update, 'notify::accent-color', update, this);

        this._watch([this._userCss]);
        this._reload();
    }

    destroy() {
        this._cancellable.cancel();
        this._settings.disconnectObject(this);
        this._unwatch();
    }

    // libadwaita adds the accent in a stylesheet of its own; GTK names the desktop's accent_color.
    _compute() {
        const [libadwaita, user] = this._sheets;
        const accent = parseStylesheet(`@define-color accent_bg_color ${accentColor()};
            @define-color accent_fg_color white;
            @define-color accent_color ${accentColor()};`);
        return compileStyle(readWindowStyle([libadwaita, accent, user], {
            dark: this._settings.colorScheme === St.SystemColorScheme.PREFER_DARK,
            highContrast: this._settings.highContrast,
            rtl: Clutter.get_default_text_direction() === Clutter.TextDirection.RTL,
            colorName,
        }));
    }

    _update() {
        if (!this._sheets)
            return;
        const style = this._compute();
        if (JSON.stringify(style) === JSON.stringify(this.style))
            return;
        this.style = style;
        this._onChanged();
    }

    async _reload() {
        const serial = ++this._serial;
        this._libadwaita ??= this._readLibadwaita().then(css => parseStylesheet(css || FALLBACK_CSS));
        const files = [];
        const [libadwaita, user] = await Promise.all([
            this._libadwaita,
            this._readCss(this._userCss, files, []),
        ]);
        if (serial !== this._serial || this._cancellable.is_cancelled())
            return;

        this._sheets = [libadwaita, parseStylesheet(user)];
        this._watch(files);
        this._update();
    }

    // Only loading libadwaita registers its stylesheet, which the Shell must not do.
    async _readLibadwaita() {
        let cancelId = 0;
        try {
            const subprocess = new Gio.Subprocess({
                argv: ['gjs', '-m', this._probeScript],
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
            });
            subprocess.init(this._cancellable);
            cancelId = this._cancellable.connect(() => subprocess.force_exit());
            const [stdout] = await subprocess.communicate_utf8_async(null, this._cancellable);
            return subprocess.get_successful() ? stdout : '';
        } catch {
            return '';
        } finally {
            if (cancelId)
                this._cancellable.disconnect(cancelId);
        }
    }

    // The stylesheet with its imports inlined; files collects every file read.
    async _readCss(file, files, importers) {
        if (importers.some(f => f.equal(file)))
            return '';
        if (!files.some(f => f.equal(file)))
            files.push(file);

        let text;
        try {
            const [bytes] = await file.load_contents_async(this._cancellable);
            text = stripComments(new TextDecoder().decode(bytes));
        } catch {
            return '';
        }

        const imports = await Promise.all([...text.matchAll(IMPORT)].map(([, reference]) => {
            const child = /^[a-z][\w+.-]*:/i.test(reference)
                ? Gio.File.new_for_uri(reference)
                : file.get_parent().resolve_relative_path(reference);
            return this._readCss(child, files, [...importers, file]);
        }));
        return text.replace(IMPORT, () => imports.shift());
    }

    _watch(files) {
        this._unwatch();
        for (const file of files) {
            const monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            // Each save ends with one of these.
            monitor.connectObject('changed', (_monitor, _file, _other, event) => {
                if (event === Gio.FileMonitorEvent.CHANGES_DONE_HINT || event === Gio.FileMonitorEvent.DELETED)
                    this._reload();
            }, this);
            this._monitors.push(monitor);
        }
    }

    _unwatch() {
        for (const monitor of this._monitors) {
            monitor.disconnectObject(this);
            monitor.cancel();
        }
        this._monitors = [];
    }
}
