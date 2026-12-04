// Opens the preferences, visits every page and a subpage, and reports active settings handlers at each step.
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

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

function findRow(widget) {
    if (widget instanceof Adw.ActionRow && widget.activatable)
        return widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const found = findRow(child);
        if (found)
            return found;
    }
    return null;
}

const loop = new GLib.MainLoop(null, false);
let mapped = false;
let afterPop = -1;
let closed = false;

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
            const pop = () => {
                sub.connect('unmap', () => {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        afterPop = active.size - beforePush;
                        // Open a second subpage and close the window while it is shown.
                        row.emit('activated');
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
        print(`${mapped}, ${afterPop} popped, ${active.size} closed`);
        loop.quit();
        return GLib.SOURCE_REMOVE;
    });
});
win.present();
loop.run();
