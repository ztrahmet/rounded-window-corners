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
import St from 'gi://St';

import {GrabHelper} from 'resource:///org/gnome/shell/ui/grabHelper.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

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
        this._grabHelper = null;
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, this);
        this._dbus.export(Gio.DBus.session, PICKER_PATH);
    }

    destroy() {
        this._grabHelper?.ungrab();
        this._dbus.unexport();
    }

    // Answers with the window that is clicked or tapped, or with nothing if none is. A second call ends the first.
    async PickWindowAsync(_params, invocation) {
        this._grabHelper?.ungrab();
        // Dims the screen, to show that it waits for a click.
        const cover = new St.Button({style: 'background-color: rgba(0, 0, 0, 0.2);'});
        cover.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));
        const grabHelper = new GrabHelper(cover);
        this._grabHelper = grabHelper;
        let point = null;
        cover.connect('clicked', () => {
            point = Clutter.get_current_event().get_coords();
            grabHelper.ungrab();
        });
        Main.uiGroup.add_child(cover);
        // In an X11 session, it fails while an app has a grab of its own.
        await grabHelper.grabAsync({actor: cover}).catch(() => {});
        cover.destroy();

        const win = point && windowAt(...point);
        invocation.return_value(new GLib.Variant('(ss)', [win?.wmClass ?? '', win?.title ?? '']));
    }
}
