/**
 * A list of toolkits, apps and single windows, kept in three settings keys
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {TOOLKITS} from '../lib/toolkitProbe.js';
import {parseWindowId} from '../lib/windowId.js';
import {appRow, chooseApp, installedApps} from './appChooser.js';
import {chooseWindow} from './windowChooser.js';

// The names of the toolkits the extension recognizes.
function toolkitNames() {
    return new Map([
        ['libadwaita', _('libadwaita Apps')],
        ['libhandy', _('libhandy Apps')],
        ['wine', _('Wine Apps')],
        ['chromium', _('Chromium and Electron Apps')],
        ['firefox', _('Firefox and Thunderbird')],
        ['java', _('Java Apps')],
        ['qt', _('Qt Apps')],
        ['gtk4', _('GTK 4 Apps')],
        ['gtk3', _('GTK 3 Apps')],
    ]);
}

function iconRow(title, subtitle, icon) {
    const row = new Adw.ActionRow({title, subtitle, use_markup: false});
    const image = Gtk.Image.new_from_icon_name(icon);
    image.icon_size = Gtk.IconSize.LARGE;
    row.add_prefix(image);
    return row;
}

function flatButton(icon, tooltip) {
    return new Gtk.Button({icon_name: icon, tooltip_text: tooltip, css_classes: ['flat'], valign: Gtk.Align.CENTER});
}

export const AppListGroup = GObject.registerClass(
class AppListGroup extends Adw.PreferencesGroup {
    /**
     * @param {Gio.Settings} settings
     * @param {string} key - The key holding the apps, by desktop ID: a list, or styles by ID.
     * @param {string} toolkitKey - The key holding the toolkits, as key holds the apps.
     * @param {string} windowKey - The key holding single windows, from windowId(), as key holds the apps.
     * @param {object} params
     * @param {string} params.title
     * @param {string} params.description
     * @param {Map<string, string>} [params.notes] - Notes on some toolkits.
     * @param {?function(string, string, string): void} [params.open] - Opens an entry's page: key, ID, name.
     */
    constructor(settings, key, toolkitKey, windowKey, {title, description, notes = new Map(), open = null}) {
        super({title, description});
        this._settings = settings;
        this._key = key;
        this._toolkitKey = toolkitKey;
        this._windowKey = windowKey;
        this._notes = notes;
        this._open = open;
        this._rows = [];

        this._add = new Adw.SplitButton({
            icon_name: 'list-add-symbolic',
            tooltip_text: _('Add App…'),
            dropdown_tooltip: _('Add Window or Toolkit'),
            css_classes: ['flat'],
            valign: Gtk.Align.CENTER,
        });
        // Its default name is the tooltip of its menu.
        this._add.update_property([Gtk.AccessibleProperty.LABEL], [_('Add App…')]);
        this._add.connect('clicked', () => chooseApp(this, this._ids(key), id => this._append(key, id)));
        this.header_suffix = this._add;

        const addToolkit = new Gio.SimpleAction({name: 'add-toolkit', parameter_type: new GLib.VariantType('s')});
        addToolkit.connect('activate', (_action, id) => this._append(toolkitKey, id.unpack()));
        const addWindow = new Gio.SimpleAction({name: 'add-window'});
        addWindow.connect('activate',
            () => chooseWindow(this, this._ids(windowKey), id => this._append(windowKey, id)));
        const actions = new Gio.SimpleActionGroup();
        actions.add_action(addToolkit);
        actions.add_action(addWindow);
        this.insert_action_group('list', actions);

        // GTK 4's destroy only runs on dispose, which a live settings handler prevents.
        let changed = [];
        this.connect('map', () => {
            changed = [key, toolkitKey, windowKey].map(k => settings.connect(`changed::${k}`, () => this._fill()));
            this._fill();
        });
        this.connect('unmap', () => changed.forEach(id => settings.disconnect(id)));
    }

    // Lists of apps, toolkits or windows are string arrays, their styles dictionaries by ID.
    _ids(key) {
        const value = this._settings.get_value(key).deepUnpack();
        return Array.isArray(value) ? value : Object.keys(value);
    }

    _append(key, id) {
        const value = this._settings.get_value(key).deepUnpack();
        if (Array.isArray(value)) {
            this._settings.set_strv(key, [...value, id]);
            return;
        }
        // A style starts as the key's default one, if it has one.
        value[id] = this._settings.get_default_value(key).deepUnpack()[id] ?? {};
        this._settings.set_value(key, new GLib.Variant('a{sa{sv}}', value));
    }

    _remove(key, id) {
        const value = this._settings.get_value(key).deepUnpack();
        if (Array.isArray(value)) {
            this._settings.set_strv(key, value.filter(other => other !== id));
            return;
        }
        delete value[id];
        this._settings.set_value(key, new GLib.Variant('a{sa{sv}}', value));
    }

    _rename(key, id, to) {
        const renamed = other => other === id ? to : other;
        const value = this._settings.get_value(key).deepUnpack();
        if (Array.isArray(value)) {
            this._settings.set_strv(key, value.map(renamed));
            return;
        }
        const styles = Object.fromEntries(Object.entries(value).map(([other, style]) => [renamed(other), style]));
        this._settings.set_value(key, new GLib.Variant('a{sa{sv}}', styles));
    }

    _fill() {
        for (const {row} of this._rows)
            this.remove(row);
        this._rows = [];

        const added = this._ids(this._toolkitKey);
        const toolkits = new Gio.Menu();
        const names = toolkitNames();
        for (const [id] of TOOLKITS) {
            const name = names.get(id);
            if (added.includes(id))
                this._addRow(iconRow(name, this._notes.get(id) ?? '', 'view-app-grid-symbolic'), this._toolkitKey, id);
            else
                toolkits.append(name, `list.add-toolkit::${id}`);
        }
        const menu = new Gio.Menu();
        menu.append(_('Window…'), 'list.add-window');
        menu.append_section(null, toolkits);
        this._add.menu_model = menu;

        const apps = installedApps();
        for (const id of this._ids(this._key))
            this._addRow(appRow(id, apps.get(id)), this._key, id);

        const windows = this._ids(this._windowKey);
        for (const id of windows) {
            const {wmClass, title} = parseWindowId(id);
            const row = iconRow(title || wmClass, title ? wmClass : _('Every window'), 'focus-windows-symbolic');
            const edit = flatButton('document-edit-symbolic', _('Edit Window'));
            edit.connect('clicked', () => chooseWindow(this, windows.filter(other => other !== id),
                to => this._rename(this._windowKey, id, to), id));
            row.add_suffix(edit);
            this._addRow(row, this._windowKey, id);
        }
    }

    _addRow(row, key, id) {
        const remove = flatButton('user-trash-symbolic', _('Remove'));
        const index = this._rows.length;
        remove.connect('clicked', () => {
            // The next entry takes the focus. The new rows have no place yet, so the page would scroll away for it.
            const viewport = this.get_ancestor(Gtk.Viewport);
            viewport.scroll_to_focus = false;
            this._remove(key, id);
            const next = this._rows[index] ?? this._rows.at(-1);
            (next?.remove ?? this._add).grab_focus();
            viewport.scroll_to_focus = true;
        });
        row.add_suffix(remove);

        if (this._open) {
            row.activatable = true;
            row.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
            row.connect('activated', () => this._open(key, id, row.title));
        }
        this.add(row);
        this._rows.push({row, remove});
    }
});
