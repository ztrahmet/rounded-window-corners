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
import GObject from 'gi://GObject';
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

// Covers the screen until it is clicked or tapped, or Escape is pressed, like the Shell's own pickers.
const PointPicker = GObject.registerClass(
class PointPicker extends St.Widget {
    constructor() {
        super({reactive: true});
        this._point = null;
        this._grabHelper = new GrabHelper(this);
        this.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));

        // Clicks are gestures since GNOME 49.
        if (Clutter.ClickGesture) {
            const click = new Clutter.ClickGesture();
            click.connect('recognize', () => {
                const {x, y} = click.get_coords_abs();
                this._pick(x, y);
            });
            this.add_action(click);
        } else {
            const click = new Clutter.ClickAction();
            click.connect('clicked', () => this._pick(...click.get_coords()));
            this.add_action(click);
        }

        // Actors have cursors of their own since GNOME 50.
        if (Clutter.CursorType)
            this.set_cursor_type(Clutter.CursorType.CROSSHAIR);
        else
            global.display.set_cursor(Meta.Cursor.CROSSHAIR);
        Main.uiGroup.add_child(this);
    }

    /**
     * @returns {Promise<?number[]>} Where the screen was clicked, or null if it was not.
     */
    async pickAsync() {
        // In an X11 session, it fails while an app has a grab of its own.
        await this._grabHelper.grabAsync({actor: this}).catch(() => {});
        if (!Clutter.CursorType)
            global.display.set_cursor(Meta.Cursor.DEFAULT);
        this.destroy();
        return this._point;
    }

    cancel() {
        this._grabHelper.ungrab();
    }

    _pick(x, y) {
        this._point = [x, y];
        this._grabHelper.ungrab();
    }
});

export class WindowPicker {
    constructor() {
        this._pointPicker = null;
        this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, this);
        this._dbus.export(Gio.DBus.session, PICKER_PATH);
    }

    destroy() {
        this._pointPicker?.cancel();
        this._dbus.unexport();
    }

    // Answers with the window that is clicked, or with nothing if none is. A second call ends the first.
    async PickWindowAsync(_params, invocation) {
        this._pointPicker?.cancel();
        const pointPicker = new PointPicker();
        this._pointPicker = pointPicker;
        const point = await pointPicker.pickAsync();
        if (this._pointPicker === pointPicker)
            this._pointPicker = null;
        const win = point && windowAt(...point);
        invocation.return_value(new GLib.Variant('(ss)', [win?.wmClass ?? '', win?.title ?? '']));
    }
}
