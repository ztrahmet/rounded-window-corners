/**
 * Window picker, which the preferences call over D-Bus
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {Inspector} from 'resource:///org/gnome/shell/ui/lookingGlass.js';

import {PICKER_INTERFACE, PICKER_PATH} from './pickerAddress.js';

const INTERFACE = `
<node>
  <interface name="${PICKER_INTERFACE}">
    <method name="PickWindow">
      <arg name="wmClass" type="s" direction="out"/>
      <arg name="title" type="s" direction="out"/>
    </method>
  </interface>
</node>`;

// The window shown at a point of the screen, if any.
function windowAt(x, y) {
    let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
    while (actor && !(actor instanceof Meta.WindowActor))
        actor = actor.get_parent();
    return actor?.metaWindow;
}

export class WindowPicker {
    constructor() {
        this._inspector = null;
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, this);
        this._dbus.export(Gio.DBus.session, PICKER_PATH);
    }

    destroy() {
        this._inspector?.destroy();
        this._dbus.unexport();
    }

    // Answers with the window that is clicked, or with nothing if none is.
    PickWindowAsync(_params, invocation) {
        this._inspector?.destroy();
        let point = null;
        // The Shell's own picker, which only tells its Looking Glass what to outline.
        const inspector = new Inspector({setBorderPaintTarget() {}});
        // It shows what is under the pointer, for debugging.
        inspector.opacity = 0;
        inspector.connect('target', (_inspector, _target, x, y) => {
            point = [x, y];
        });
        inspector.connect('closed', () => inspector.destroy());
        // Its label, in the middle of the screen, is gone by now and doesn't cover the window.
        inspector.connect('destroy', () => {
            this._inspector = null;
            const win = point && windowAt(...point);
            invocation.return_value(new GLib.Variant('(ss)', [win?.wmClass ?? '', win?.title ?? '']));
        });
        this._inspector = inspector;
    }
}
