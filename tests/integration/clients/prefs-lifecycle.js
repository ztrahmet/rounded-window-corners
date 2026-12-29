// Uses the preferences as a person would, and prints what happened, which run.sh checks.
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

const [extDir, gresource] = ARGV;
Gio.Resource.load(gresource)._register();
Adw.init();

const src = Gio.SettingsSchemaSource.new_from_directory(
    `${extDir}/schemas`, Gio.SettingsSchemaSource.get_default(), false);
const schema = src.lookup('org.gnome.shell.extensions.rounded-window-corners-native', true);
const settings = new Gio.Settings({settings_schema: schema});

const active = new Set();
const origConnect = settings.connect.bind(settings);
const origDisconnect = settings.disconnect.bind(settings);
settings.connect = (signal, cb) => {
    const id = origConnect(signal, cb);
    active.add(id);
    return id;
};
settings.disconnect = id => {
    active.delete(id);
    return origDisconnect(id);
};

const {extensionManager} = await import('resource:///org/gnome/Shell/Extensions/js/extensionsService.js');
const [, bytes] = Gio.File.new_for_path(`${extDir}/metadata.json`).load_contents(null);
const metadata = JSON.parse(new TextDecoder().decode(bytes));
const ext = extensionManager.createExtensionObject({
    ...Object.fromEntries(Object.entries(metadata).map(
        ([k, v]) => [k, new GLib.Variant(Array.isArray(v) ? 'as' : 's', v)])),
    path: new GLib.Variant('s', extDir),
});

const {default: Prefs} = await import(`file://${extDir}/prefs.js`);
const {chooseApp} = await import(`file://${extDir}/prefs/appChooser.js`);
const {chooseWindow} = await import(`file://${extDir}/prefs/windowChooser.js`);
const prefs = new Prefs({...ext.metadata, dir: ext.dir, path: ext.path});
ext.stateObj = prefs;
prefs.getSettings = () => settings;

const win = new Adw.PreferencesWindow();
const mainPages = [];
const origAdd = win.add.bind(win);
win.add = page => {
    mainPages.push(page);
    return origAdd(page);
};
let subNav = null;
const origPush = win.push_subpage.bind(win);
win.push_subpage = nav => {
    subNav = nav;
    return origPush(nav);
};
prefs.fillPreferencesWindow(win);

function find(widget, matches) {
    if (matches(widget))
        return widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const found = find(child, matches);
        if (found)
            return found;
    }
    return null;
}
const findRow = page => find(page, widget => widget instanceof Adw.ActionRow && widget.activatable);
const isRemove = widget => widget instanceof Gtk.Button && widget.tooltip_text === 'Remove';
const styles = () => settings.get_value('toolkit-styles').recursiveUnpack();
// Resolves once the condition holds.
const until = condition => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
    if (!condition())
        return GLib.SOURCE_CONTINUE;
    resolve();
    return GLib.SOURCE_REMOVE;
}));

// Resolves once a scroll position has kept still for half a second.
function untilStill(position) {
    let last = NaN;
    let count = 0;
    return until(() => {
        count = position.value === last ? count + 1 : 0;
        last = position.value;
        return count === 10;
    });
}

function evalInShell(code) {
    return Gio.DBus.session.call('org.gnome.Shell', '/org/gnome/Shell', 'org.gnome.Shell', 'Eval',
        new GLib.Variant('(s)', [code]), null, Gio.DBusCallFlags.NONE, -1, null);
}

// The first style in the list is Chromium's.
function changeStyle(subpage) {
    find(subpage, widget => widget instanceof Adw.SwitchRow).active = true;
    find(subpage, widget => widget instanceof Adw.SpinRow && widget.title === 'Corner Radius').value = 20;
    return JSON.stringify(styles().chromium);
}

async function openStyle() {
    findRow(mainPages.at(-1)).emit('activated');
    await until(() => subNav.get_mapped());
}

async function useStyles() {
    const mapped = active.size > 0;
    for (const page of mainPages)
        win.set_visible_page(page);
    await until(() => mainPages.filter(page => page.get_mapped()).length === 1);
    const before = active.size;
    await openStyle();
    const changed = changeStyle(subNav.child);
    win.pop_subpage();
    await until(() => !subNav.get_mapped());
    const popped = active.size - before;
    const ids = Object.keys(styles());
    find(findRow(mainPages.at(-1)), isRemove).emit('clicked');
    const removed = ids.filter(id => !(id in styles())).join();
    return `${mapped}, ${popped} popped; ${changed}, ${removed} removed`;
}

// From the middle of a list longer than the page.
async function removeEntry() {
    const page = mainPages[1];
    settings.set_strv('blocklist', Array.from({length: 30}, (_, i) => `app${i}`));
    win.set_visible_page(page);
    const position = find(page, widget => widget instanceof Gtk.ScrolledWindow).vadjustment;
    await until(() => position.upper > 2 * position.page_size);
    const button = find(find(page, widget => widget.title === 'app15'), isRemove);
    button.grab_focus();
    await until(() => position.value > 0);
    await untilStill(position);
    const before = position.value;
    button.emit('clicked');
    await untilStill(position);
    const row = win.get_focus()?.get_ancestor(Adw.ActionRow);
    return `${row?.title}, ${position.value === before ? 'in place' : `scrolled from ${before} to ${position.value}`}`;
}

async function pickWindow() {
    chooseWindow(win, [], () => {});
    const pick = find(win, widget => widget instanceof Adw.ButtonRow && widget.title === 'Pick Window');
    await until(() => pick.get_mapped());
    pick.activate();
    const waiting = pick.sensitive;
    await evalInShell(`const {Clutter} = imports.gi;
        const keyboard = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED])
            keyboard.notify_keyval(imports.gi.GLib.get_monotonic_time(), Clutter.KEY_Escape, state);`);
    await until(() => pick.sensitive);
    win.visible_dialog.close();
    await until(() => !pick.get_mapped());
    return waiting ? 'not greyed out' : 'greyed out, then ready';
}

async function escapeAppChooser() {
    chooseApp(win, [], () => {});
    const dialog = win.visible_dialog;
    await until(() => dialog.get_mapped());
    // GTK's search entry sends this on Escape.
    find(dialog, widget => widget instanceof Gtk.SearchEntry).emit('stop-search');
    return win.visible_dialog === dialog ? 'still open' : 'closed';
}

async function run() {
    win.present();
    await until(() => win.get_mapped());
    const used = await useStyles();
    const focus = await removeEntry();
    const picked = await pickWindow();
    const escaped = await escapeAppChooser();
    // Closed while the subpage of a style that inherits everything is shown.
    settings.set_value('toolkit-styles', new GLib.Variant('a{sa{sv}}', {gtk3: {}}));
    win.set_visible_page(mainPages.at(-1));
    await until(() => mainPages.at(-1).get_mapped());
    await openStyle();
    win.close();
    await until(() => !win.get_mapped());
    print(`${used}, ${active.size} closed\n${focus}\n${picked}\n${escaped}\n${JSON.stringify(styles())}`);
}

const loop = new GLib.MainLoop(null, false);
run().catch(printerr).finally(() => loop.quit());
await loop.runAsync();
