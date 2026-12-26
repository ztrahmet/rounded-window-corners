/**
 * Window style from libadwaita and gtk.css, as GTK computes it
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {LIBADWAITA} from './customStyle.js';
import {compileStyle} from './shadowProfile.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const SIGTERM = 15;

export class StyleResolver {
    /**
     * @param {string} extensionPath
     * @param {Gio.Settings} settings
     * @param {function(): void} onChanged - Called when the style changes.
     */
    constructor(extensionPath, settings, onChanged) {
        this._script = GLib.build_filenamev([extensionPath, 'tools', 'window-style.js']);
        this._settings = settings;
        this._onChanged = onChanged;
        this._process = null;
        this._json = null;
        this._styles = null;
        this._files = [];
        this._monitors = [];

        const refresh = () => this._refresh();
        this._system = St.Settings.get();
        this._system.connectObject('notify::color-scheme', onChanged,
            'notify::high-contrast', refresh, 'notify::accent-color', refresh, this);

        // The last one, so windows have their style at once after login and unlock.
        this._use(settings.get_string('native-style'));
        this._refresh();
    }

    destroy() {
        this._system.disconnectObject(this);
        this._stop();
        this._unwatch();
    }

    /**
     * @returns {?object} From compileStyle(), or null until GTK has computed it for the first time.
     */
    get style() {
        const dark = this._system.colorScheme === St.SystemColorScheme.PREFER_DARK;
        return this._styles?.[dark ? 'dark' : 'light'] ?? null;
    }

    /**
     * @param {string} json - From tools/window-style.js.
     * @returns {boolean} Whether it is a style, and another one than before.
     */
    _use(json) {
        if (json === this._json)
            return false;
        try {
            const {light, dark, files} = JSON.parse(json);
            this._styles = {light: compileStyle(light), dark: compileStyle(dark)};
            this._watch(files);
        } catch {
            return false;
        }
        this._json = json;
        return true;
    }

    // GTK runs in a process of its own, as the Shell must not load it. A change meanwhile starts over.
    async _refresh() {
        this._stop();
        const {highContrast, accentColor} = this._system;
        const accent = Object.keys(St.SystemAccentColor).find(key => St.SystemAccentColor[key] === accentColor);
        let process = null;
        let json = '';
        try {
            // Without INHERIT_FDS, GLib forks the whole Shell, which holds it up for over 10 ms. The time limit is for
            // a gtk.css that never ends, such as one importing a pipe. Debug messages would mix with the output.
            process = Gio.Subprocess.new(
                ['env', '-u', 'G_MESSAGES_DEBUG', 'timeout', '10', 'gjs', '-m', this._script,
                    highContrast ? '1' : '0', accent.toLowerCase()],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE | Gio.SubprocessFlags.INHERIT_FDS);
            this._process = process;
            [json] = await process.communicate_utf8_async(null, null);
        } catch {
            // Without gjs, the style stays as it is.
        }
        if (this._process !== process)
            return;
        this._process = null;

        const watched = this._files;
        if (this._use(json))
            this._settings.set_string('native-style', json);
        else if (!this._styles)
            this._styles = {light: compileStyle(LIBADWAITA), dark: compileStyle(LIBADWAITA)};
        else
            return;
        this._onChanged();
        // A file only watched from now on may have changed since GTK read it.
        if (this._files !== watched)
            this._refresh();
    }

    // Passed on to gjs by timeout.
    _stop() {
        this._process?.send_signal(SIGTERM);
        this._process = null;
    }

    _watch(files) {
        if (`${files}` === `${this._files}`)
            return;
        this._unwatch();
        this._files = files;
        this._monitors = files.map(path => {
            const monitor = Gio.File.new_for_path(path).monitor_file(Gio.FileMonitorFlags.NONE, null);
            // Each save ends with one of these.
            monitor.connectObject('changed', (_monitor, _file, _other, event) => {
                if (event === Gio.FileMonitorEvent.CHANGES_DONE_HINT || event === Gio.FileMonitorEvent.DELETED)
                    this._refresh();
            }, this);
            return monitor;
        });
    }

    _unwatch() {
        for (const monitor of this._monitors) {
            monitor.disconnectObject(this);
            monitor.cancel();
        }
        this._monitors = [];
    }
}
