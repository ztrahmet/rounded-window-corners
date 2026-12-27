// Opens the preferences, visits every page and a subpage, changes a style in it and removes it from the list. Reports
// active settings handlers at each step, and what was stored.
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
const styles = () => settings.get_value('toolkit-styles').recursiveUnpack();

// The first style in the list is Chromium's.
function changeStyle(subpage) {
    find(subpage, widget => widget instanceof Adw.SwitchRow).active = true;
    find(subpage, widget => widget instanceof Adw.SpinRow && widget.title === 'Corner Radius').value = 20;
    changed = JSON.stringify(styles().chromium);
}

function removeStyle(row) {
    const before = Object.keys(styles());
    find(row, widget => widget instanceof Gtk.Button && widget.tooltip_text === 'Remove').emit('clicked');
    removed = before.filter(id => !(id in styles())).join();
}

const loop = new GLib.MainLoop(null, false);
let mapped = false;
let afterPop = -1;
let closed = false;
let changed = '';
let removed = '';

win.connect('map', () => {
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        try {
            mapped = active.size > 0;
            for (const page of mainPages)
                win.set_visible_page(page);
            const beforePush = active.size;
            const row = findRow(mainPages.at(-1));
            row.emit('activated');
            const sub = subNav.get_child();
            changeStyle(sub);
            const pop = () => {
                sub.connect('unmap', () => {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        afterPop = active.size - beforePush;
                        removeStyle(findRow(mainPages.at(-1)));
                        // Open a second subpage and close the window while it is shown.
                        findRow(mainPages.at(-1)).emit('activated');
                        const second = subNav.get_child();
                        if (second.get_mapped())
                            win.close();
                        else
                            second.connect('map', () => win.close());
                        return GLib.SOURCE_REMOVE;
                    });
                });
                win.pop_subpage();
            };
            if (sub.get_mapped())
                pop();
            else
                sub.connect('map', pop);
        } catch (e) {
            printerr(e);
            loop.quit();
        }
        return GLib.SOURCE_REMOVE;
    });
});
win.connect('unmap', () => {
    if (closed)
        return;
    closed = true;
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        print(`${mapped}, ${afterPop} popped, ${active.size} closed; ${changed}, ${removed} removed`);
        loop.quit();
        return GLib.SOURCE_REMOVE;
    });
});
win.present();
loop.run();
