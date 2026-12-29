/**
 * A dialog to choose a single window, by clicking it or by its class and title
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {PICKER_INTERFACE, PICKER_PATH} from '../lib/pickerAddress.js';
import {parseWindowId, windowId} from '../lib/windowId.js';

Gio._promisify(Gio.DBusConnection.prototype, 'call');

/**
 * Asks for a single window, to click or to name by its class and title.
 *
 * @param {Gtk.Widget} parent
 * @param {string[]} exclude - Window IDs not to accept.
 * @param {function(string): void} chosen - Called with the window's ID.
 * @param {string} [edited] - The window ID to edit, instead of adding one.
 */
export function chooseWindow(parent, exclude, chosen, edited = '') {
    const old = parseWindowId(edited);
    const cancel = new Gtk.Button({label: _('Cancel')});
    const save = new Gtk.Button({label: edited ? _('Save') : _('Add'), css_classes: ['suggested-action']});
    const pick = new Adw.ButtonRow({title: _('Pick Window'), start_icon_name: 'find-location-symbolic'});
    const wmClass = new Adw.EntryRow({title: _('Window Class'), text: old.wmClass, activates_default: true});
    const title = new Adw.EntryRow({title: _('Window Title'), text: old.title, activates_default: true});

    const picking = new Adw.PreferencesGroup();
    picking.add(pick);
    const typing = new Adw.PreferencesGroup({
        description: _('Clear the title to choose every window of the class'),
    });
    typing.add(wmClass);
    typing.add(title);
    const page = new Adw.PreferencesPage();
    page.add(picking);
    page.add(typing);

    const header = new Adw.HeaderBar({show_start_title_buttons: false, show_end_title_buttons: false});
    header.pack_start(cancel);
    header.pack_end(save);
    const view = new Adw.ToolbarView({content: page});
    view.add_top_bar(header);
    const dialog = new Adw.Dialog({
        title: edited ? _('Edit Window') : _('Add Window'), content_width: 420, child: view, default_widget: save,
    });

    const changed = () => {
        save.sensitive = (wmClass.text !== '' || title.text !== '') &&
            !exclude.includes(windowId(wmClass.text, title.text));
    };
    wmClass.connect('changed', changed);
    title.connect('changed', changed);
    changed();
    pick.connect('activated', async () => {
        // Greyed out until a window is picked, or for good if the extension is turned off.
        pick.sensitive = false;
        try {
            const reply = await Gio.DBus.session.call('org.gnome.Shell', PICKER_PATH, PICKER_INTERFACE, 'PickWindow',
                null, null, Gio.DBusCallFlags.NONE, GLib.MAXINT32, null);
            const picked = reply.deepUnpack();
            if (picked.some(Boolean))
                [wmClass.text, title.text] = picked;
            pick.sensitive = true;
            pick.grab_focus();
        } catch {
            // The extension is turned off.
        }
    });
    cancel.connect('clicked', () => dialog.close());
    save.connect('clicked', () => {
        dialog.close();
        chosen(windowId(wmClass.text, title.text));
    });
    dialog.present(parent);
}
