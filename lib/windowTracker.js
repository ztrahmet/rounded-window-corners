/**
 * Window tracker and effect lifecycle manager
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {customStyle} from './customStyle.js';
import {
    HdrRoundedCornersEffect, RoundedCornersEffect, ShadowRoomEffect, picture, showsHdr,
} from './roundedCornersEffect.js';
import {SharpRoundedCornersEffect, newSnippet} from './sharpRoundedCornersEffect.js';
import {compileStyle} from './shadowProfile.js';
import {STYLE_KEYS, StyleValues} from './styleSettings.js';
import {StyleResolver} from './styleResolver.js';
import {windowToolkit} from './toolkitProbe.js';
import {parseWindowId} from './windowId.js';

const EFFECT_NAME = 'rounded-window-corners';
const ROOM_NAME = 'rounded-window-corners-room';
const SHARP_NAME = 'rounded-window-corners-sharp';

const ROUNDABLE_TYPES = new Set([
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
]);

// The toolkits whose apps round their windows themselves, and their switches.
const SWITCHES = new Map([
    ['libadwaita', 'round-libadwaita-apps'],
    ['libhandy', 'round-libhandy-apps'],
]);

// The class of extensions' shaders, which is Clutter's since GNOME 51.
const ShaderEffect = Shell.GLSLEffect ?? Clutter.ShaderEffect;

const RULE_KEYS = [
    ...SWITCHES.values(), 'round-maximized', 'round-overview', 'round-overview-maximized', 'sharp-windows',
    'use-allowlist', 'blocklist', 'allowlist', 'blocklist-toolkits', 'allowlist-toolkits',
    'blocklist-windows', 'allowlist-windows',
];

// Override-redirect windows and Wayland popups never take a type that is rounded.
function neverRounded(win) {
    return win.is_override_redirect() ||
        (win.get_client_type() === Meta.WindowClientType.WAYLAND && !ROUNDABLE_TYPES.has(win.windowType));
}

function tilingOf(win) {
    if (win.maximizedHorizontally && win.maximizedVertically)
        return 'maximized';
    return win.maximizedHorizontally || win.maximizedVertically ? 'tiled' : null;
}

// A dialog from another process, like the file chooser portal's, takes that process's app.
function appId(win) {
    let top = win;
    let parent = win.get_transient_for();
    while (parent?.get_pid() === top.get_pid()) {
        top = parent;
        parent = top.get_transient_for();
    }
    const tracker = Shell.WindowTracker.get_default();
    if (!parent)
        return tracker.get_window_app(win)?.get_id();
    const apps = Shell.AppSystem.get_default();
    const instance = top.get_wm_class_instance();
    const wmClass = top.get_wm_class();
    const lookupId = id => id ? apps.lookup_app(`${id}.desktop`) : null;
    const app = apps.lookup_startup_wmclass(instance) ?? apps.lookup_startup_wmclass(wmClass) ??
        apps.lookup_desktop_wmclass(instance) ?? apps.lookup_desktop_wmclass(wmClass) ??
        lookupId(top.get_sandboxed_app_id()) ?? lookupId(top.get_gtk_application_id()) ??
        (!top.is_remote() && top.get_pid() > 0 ? tracker.get_app_from_pid(top.get_pid()) : null);
    return app?.get_id();
}

// Whether an entry in the settings is this window. An empty class or title stands for any.
function isWindow(win, {wmClass, title}) {
    return (!wmClass || wmClass === win.wmClass) && (!title || title === win.title);
}

const rgba = ({red, green, blue, alpha}) => [red, green, blue, alpha].map(v => v / 255);

function readColor(css) {
    const [found, color] = Cogl.Color.from_string(css);
    return found ? rgba(color) : null;
}

// A style's values, its custom style built once. Without a border method, the next style's applies.
function readStyle(values) {
    const [accent] = St.ThemeContext.get_for_stage(global.stage).get_accent_color();
    return {
        style: values['custom-style'] ? compileStyle(customStyle(values, rgba(accent), readColor)) : null,
        border: values['border-method'],
        borderWidth: values['border-width'],
    };
}

export class WindowTracker {
    /**
     * @param {string} extensionPath
     * @param {Gio.Settings} settings
     */
    constructor(extensionPath, settings) {
        // A window maps to null while its toolkit is being probed.
        this._windows = new Map();
        this._laters = new Set();
        this._extensionPath = extensionPath;
        this._settings = settings;
        this._values = new StyleValues(settings);
        this._sharpSnippet = null;
        this._styles = null;

        this._settings.connectObject('change-event', (_settings, keys) => {
            this._settingsChanged(keys && keys.map(key => GLib.quark_to_string(key)));
            return false;
        }, this);
        this._settingsChanged(null);
        // Rereads the styles, which may draw the accent color.
        St.Settings.get().connectObject('notify::accent-color',
            () => this._settingsChanged(['outline-accent', 'window-styles', 'app-styles', 'toolkit-styles']), this);

        for (const actor of global.get_window_actors())
            this._track(actor);

        // Other extensions start animating a window as the Shell does something with it, so look once they have.
        const animated = (actor, change) => this._windows.get(actor)?.followAnimation(change);
        global.display.connectObject(
            'window-created', (_display, win) => this._track(win.get_compositor_private(), true),
            'grab-op-begin', (_display, win) => animated(win.get_compositor_private()),
            GObject.ConnectFlags.AFTER, this);
        for (const signal of ['size-change', 'size-changed']) {
            global.window_manager.connectObject(signal,
                (_wm, actor) => animated(actor), GObject.ConnectFlags.AFTER, this);
        }
        for (const signal of ['minimize', 'unminimize']) {
            global.window_manager.connectObject(signal,
                (_wm, actor) => animated(actor, {minimizes: true}), GObject.ConnectFlags.AFTER, this);
        }
        // The Shell starts to open one a moment after the signal.
        global.window_manager.connectObject(
            'map', (_wm, actor) => {
                const later = global.compositor.get_laters().add(Meta.LaterType.IDLE, () => {
                    this._laters.delete(later);
                    animated(actor, {opensOrCloses: true});
                    return GLib.SOURCE_REMOVE;
                });
                this._laters.add(later);
            },
            'destroy', (_wm, actor) => animated(actor, {opensOrCloses: true}), GObject.ConnectFlags.AFTER, this);

        const overviewChanged = () => {
            if (!this._rules.overview || this._rules.overviewMaximized)
                this._syncAll();
        };
        Main.overview.connectObject('showing', overviewChanged, 'hidden', overviewChanged, this);
        St.ThemeContext.get_for_stage(global.stage).connectObject('notify::scale-factor', () => this._syncAll(), this);

        // The Shell closes the remaining windows only after GJS is gone, when an effect's vfuncs would crash it.
        global.connectObject('shutdown', () => this.destroy(), this);
    }

    destroy() {
        global.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.overview.disconnectObject(this);
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        this._settings.disconnectObject(this);
        St.Settings.get().disconnectObject(this);

        for (const later of this._laters)
            global.compositor.get_laters().remove(later);
        for (const actor of this._windows.keys())
            this._untrack(actor);

        this._styles?.destroy();
    }

    /**
     * @param {Meta.Window} win
     * @param {?string} toolkit - From windowToolkit().
     * @returns {?object} {style, border, borderWidth}, or null if not rounded; style is null until GTK has computed it.
     */
    roundingFor(win, toolkit) {
        const {allowlist, apps, toolkits, windows, switchedOff, overview} = this._rules;
        if (Main.overview.visible && !overview)
            return null;
        const app = appId(win);
        const listed = toolkits.includes(toolkit) || apps.includes(app) || windows.some(entry => isWindow(win, entry));
        if (allowlist ? !listed : listed || switchedOff.has(toolkit))
            return null;

        // The window's style, then its app's, its toolkit's and the general one, which has a border method.
        const own = this._windowStyles.filter(([entry]) => isWindow(win, entry)).map(([, style]) => style);
        const chain = [...own, this._appStyles.get(app), this._toolkitStyles.get(toolkit), this._general]
            .filter(Boolean);
        const {border, borderWidth} = chain.find(entry => entry.border);
        return {style: chain.find(entry => entry.style)?.style ?? this._styles.style, border, borderWidth};
    }

    get roundsMaximized() {
        return this._rules.maximized || (this._rules.overviewMaximized && Main.overview.visible);
    }

    get keepsSharp() {
        return this._rules.sharp;
    }

    get listsWindows() {
        return this._rules.windows.length > 0 || this._windowStyles.length > 0;
    }

    get sharpSnippet() {
        this._sharpSnippet ??= newSnippet();
        return this._sharpSnippet;
    }

    // Rereads only what the changed keys affect; null means any key may have changed.
    _settingsChanged(keys) {
        const changed = names => !keys || keys.some(key => names.includes(key));
        if (changed(RULE_KEYS))
            this._readRules();
        if (changed(STYLE_KEYS)) {
            this._general = readStyle(this._values.general());
            // libadwaita and gtk.css are read only while the general style follows them.
            if (this._general.style) {
                this._styles?.destroy();
                this._styles = null;
            } else {
                this._styles ??= new StyleResolver(this._extensionPath, this._settings, () => this._syncAll());
            }
        }
        // Those with a class and title come first, then those with a title, then those with a class.
        if (changed(['window-styles'])) {
            const rank = ({wmClass, title}) => 2 * Boolean(title) + Boolean(wmClass);
            this._windowStyles = [...this._readStyles('window-styles')]
                .map(([id, style]) => [parseWindowId(id), style])
                .sort(([a], [b]) => rank(b) - rank(a));
        }
        if (changed(['app-styles']))
            this._appStyles = this._readStyles('app-styles');
        if (changed(['toolkit-styles']))
            this._toolkitStyles = this._readStyles('toolkit-styles');
        this._syncAll();
    }

    _readRules() {
        const allowlist = this._settings.get_boolean('use-allowlist');
        const list = allowlist ? 'allowlist' : 'blocklist';
        this._rules = {
            allowlist,
            apps: this._settings.get_strv(list),
            toolkits: this._settings.get_strv(`${list}-toolkits`),
            windows: this._settings.get_strv(`${list}-windows`).map(parseWindowId),
            switchedOff: new Set([...SWITCHES.keys()].filter(toolkit =>
                !this._settings.get_boolean(SWITCHES.get(toolkit)))),
            maximized: this._settings.get_boolean('round-maximized'),
            overview: this._settings.get_boolean('round-overview'),
            overviewMaximized: this._settings.get_boolean('round-overview-maximized'),
            sharp: this._settings.get_boolean('sharp-windows'),
        };
    }

    _readStyles(key) {
        const entries = Object.entries(this._settings.get_value(key).deepUnpack());
        return new Map(entries.map(([id, entry]) => [id, readStyle(this._values.of(entry))]));
    }

    _syncAll() {
        for (const window of this._windows.values())
            window?.sync();
    }

    async _track(actor, opens = false) {
        if (neverRounded(actor.metaWindow))
            return;

        this._windows.set(actor, null);
        actor.connectObject('destroy', () => this._untrack(actor), this);

        const toolkit = await windowToolkit(actor.metaWindow);
        if (this._windows.get(actor) === null)
            this._windows.set(actor, new RoundedWindow(actor, toolkit, this, opens));
    }

    _untrack(actor) {
        actor.disconnectObject(this);
        this._windows.get(actor)?.destroy();
        this._windows.delete(actor);
    }
}

class RoundedWindow {
    constructor(actor, toolkit, tracker, opens) {
        this._actor = actor;
        this._metaWindow = actor.metaWindow;
        this._toolkit = toolkit;
        this._tracker = tracker;
        this._effect = null;
        this._sharp = null;
        this._room = null;
        // The actor ours are on, and another extension's effect that animates the window.
        this._host = null;
        this._animation = null;
        // Whether that one minimizes or restores it.
        this._minimizing = false;
        this._texture = null;
        this._style = null;
        this._width = 0;
        this._height = 0;
        this._tiling = tilingOf(this._metaWindow);
        this._fullscreen = this._metaWindow.fullscreen;
        this._hdr = actor.peek_stage_views().some(showsHdr);

        const sync = () => this.sync();
        // An X11 window gets its surface, or a new one, after it is created.
        actor.connectObject('notify::size', sync, 'notify::child-transform', sync, 'child-added', sync,
            'damaged', () => {
                if (this._pictureDrawn())
                    this.sync();
            }, 'stage-views-changed', () => this._syncHdr(), this);
        // The Shell finds the window's app again on these, so sync after it.
        this._metaWindow.connectObject('notify::appears-focused', sync, 'notify::window-type', sync,
            'notify::wm-class', sync, GObject.ConnectFlags.AFTER,
            'notify::gtk-application-id', sync, GObject.ConnectFlags.AFTER,
            'notify::title', () => {
                if (tracker.listsWindows)
                    this.sync();
            }, this);
        // Its toolkit may be known only after its animation has started.
        this.followAnimation({opensOrCloses: opens});
        this.sync();
    }

    destroy() {
        this._actor.disconnectObject(this);
        this._metaWindow.disconnectObject(this);
        this._texture?.disconnectObject(this);
        this._animation?.disconnectObject(this);
        if (this._effect)
            this._removeEffects();
    }

    sync() {
        this._watchTexture();
        [, this._width, this._height] = this._texture ? this._texture.get_preferred_size() : [false, 0, 0];

        const drawing = this._drawing();
        const sharp = this._tracker.keepsSharp;
        if (this._effect && Boolean(this._sharp) !== sharp)
            this._removeEffects();
        if (drawing && !this._effect)
            this._addEffects(sharp);
        if (drawing)
            this._update(drawing);
        const active = drawing !== null;
        const drawer = this._sharp ?? this._effect;
        if (drawer && drawer.enabled !== active) {
            this._room.enabled = active;
            this._effect.setActive(active);
            drawer.enabled = active;
            this._host.invalidate_paint_volume();
        }
    }

    /**
     * As in libadwaita, a new state shows with the app's next picture, whatever its size.
     *
     * @returns {boolean} Whether the state shown changed.
     */
    _pictureDrawn() {
        const tiling = tilingOf(this._metaWindow);
        const {fullscreen} = this._metaWindow;
        if (tiling === this._tiling && fullscreen === this._fullscreen)
            return false;
        this._tiling = tiling;
        this._fullscreen = fullscreen;
        return true;
    }

    // Follow the app's picture, which an X11 window can swap for a new one.
    _watchTexture() {
        const texture = this._actor.get_texture();
        if (texture === this._texture)
            return;
        this._texture?.disconnectObject(this);
        this._texture = texture;
        this._texture?.connectObject('size-changed', () => {
            this._pictureDrawn();
            this.sync();
        }, this);
        // During an animation, ours are on the picture that was swapped.
        if (this._effect && this._animation)
            this._moveEffects();
    }

    // What the window is drawn with, or null when its look draws nothing, as when maximized.
    _drawing() {
        const win = this._metaWindow;
        if (this._width === 0 || this._fullscreen || !ROUNDABLE_TYPES.has(win.windowType))
            return null;
        const rounding = this._tracker.roundingFor(win, this._toolkit);
        if (!rounding)
            return null;

        // Until GTK has computed libadwaita's style, a window keeps the one it has.
        this._style = rounding.style ?? this._style;
        if (!this._style)
            return null;

        // Tiled and maximized windows take libadwaita's look, or keep their corners and outline if the settings say so.
        const states = this._tracker.roundsMaximized ? this._style.rounded : this._style;
        const state = states[this._tiling ?? 'normal'];
        return state.draws ? {...rounding, state} : null;
    }

    // HDR follows the window's monitors, whose views mutter makes anew as HDR switches. Off screen, it keeps its own.
    _syncHdr() {
        const views = this._actor.peek_stage_views();
        const hdr = views.some(showsHdr);
        if (views.length === 0 || hdr === this._hdr)
            return;
        this._hdr = hdr;
        if (this._effect) {
            this._removeEffects();
            this.sync();
        }
    }

    _addEffects(sharp) {
        this._effect = this._hdr ? new HdrRoundedCornersEffect(this._actor) : new RoundedCornersEffect(this._actor);
        this._effect.enabled = !sharp;
        this._room = new ShadowRoomEffect(this._effect);
        this._sharp = sharp ? new SharpRoundedCornersEffect(this._tracker.sharpSnippet, this._effect) : null;
        this._attachEffects();
    }

    // Ours go first, as effects like the Shell's dimmer size themselves from those before them. Moving the others after
    // ours drops their transitions, so while a window isn't rounded, ours are only disabled, not removed.
    _attachEffects() {
        this._host = this._animation ? picture(this._actor) : this._actor;
        // One that is being removed is still listed, but has no actor.
        const others = this._host.get_effects().filter(effect => effect.get_actor());
        others.forEach(effect => this._host.remove_effect(effect));
        this._host.add_effect_with_name(ROOM_NAME, this._room);
        this._host.add_effect_with_name(EFFECT_NAME, this._effect);
        if (this._sharp)
            this._host.add_effect_with_name(SHARP_NAME, this._sharp);
        others.forEach(effect => this._host.add_effect(effect));
    }

    _detachEffects() {
        this._host.remove_effect(this._effect);
        if (this._sharp)
            this._host.remove_effect(this._sharp);
        this._host.remove_effect(this._room);
    }

    /**
     * Another extension's animation must draw the finished window, so ours go on the window's picture until it's gone.
     * That is a deform effect, which leaves no room for a shadow after it, or a shader that opens or closes the window.
     *
     * @param {object} [change] - What the Shell does with the window.
     * @param {boolean} [change.opensOrCloses] - Only then shaders count, as others may stay on it for its whole life.
     * @param {boolean} [change.minimizes] - Also for restoring it. The effect this adds replaces one still followed.
     */
    followAnimation({opensOrCloses = false, minimizes = false} = {}) {
        if (this._animation?.get_actor() && !minimizes)
            return;
        const animates = effect => effect === this._animation || effect instanceof Clutter.DeformEffect ||
            (opensOrCloses && effect instanceof ShaderEffect && effect !== this._effect);
        const animation = this._actor.get_effects().findLast(effect => effect.get_actor() && animates(effect)) ?? null;
        if (animation === this._animation)
            return;
        this._animation?.disconnectObject(this);
        this._animation = animation;
        this._minimizing = minimizes;
        this._animation?.connectObject('notify::actor', () => this.followAnimation(), this);
        if (this._effect) {
            this._moveEffects();
            this.sync();
        }
    }

    _moveEffects() {
        this._detachEffects();
        this._attachEffects();
    }

    _removeEffects() {
        this._detachEffects();
        this._effect = this._sharp = this._room = null;
    }

    // The frame's margins sit inside the app's picture, which on X11 can lag behind the buffer.
    _update({state, border, borderWidth}) {
        const win = this._metaWindow;
        const x11 = win.get_client_type() === Meta.WindowClientType.X11;
        const buffer = win.get_buffer_rect();
        // On a monitor of another scale, mutter 48 and 49 keep a Wayland window's old frame, so work it out again.
        const frame = x11 ? win.get_frame_rect() : win.client_rect_to_frame_rect(buffer);
        // With monitors laid out in screen pixels, as by default in mutter 48 and 49, mutter scales a Wayland window's
        // picture, and an X11 app draws its own at the theme's scale.
        const pictureScale = this._actor.get_child_transform().get_x_scale();
        const scale = x11 ? St.ThemeContext.get_for_stage(global.stage).scale_factor : pictureScale;
        const x1 = (frame.x - buffer.x) / scale;
        const y1 = (frame.y - buffer.y) / scale;
        const x2 = (this._width * pictureScale - (buffer.x + buffer.width - frame.x - frame.width)) / scale;
        const y2 = (this._height * pictureScale - (buffer.y + buffer.height - frame.y - frame.height)) / scale;
        const unit = this._host === this._actor ? scale : scale / pictureScale;
        const look = win.appearsFocused ? state.focused : state.backdrop;
        const declared = !frame.equal(buffer);
        this._effect.update([x1, y1, x2, y2], look, border, borderWidth, declared, unit);
        this._sharp?.update([x1, y1, x2, y2], look, border, declared);

        // Effects that minimize a window aim by its own size, so with room around it they would miss the icon.
        const reach = this._minimizing ? 0 : state.reach;
        if (this._room.setBox([x1 - reach, y1 - reach, x2 + reach, y2 + reach].map(v => v * unit))) {
            this._host.invalidate_paint_volume();
            this._host.queue_redraw();
        }
    }
}
