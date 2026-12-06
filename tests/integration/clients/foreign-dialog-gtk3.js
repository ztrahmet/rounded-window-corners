// A GTK 3 dialog from a process of its own, over the X11 window whose ID is given, as the file chooser portal puts one.
// It takes Settings' WM class, so it has an app of its own, and opens a dialog over itself.
imports.gi.versions.Gtk = '3.0';
imports.gi.versions.GdkX11 = '3.0';
const {Gtk, Gdk, GdkX11} = imports.gi;
Gtk.init(null);
if (ARGV[1] !== 'gtk-app-id')
    Gdk.set_program_class('org.gnome.Settings');
const w = new Gtk.Window({
    default_width: 300, default_height: 200, title: 'rwc-foreign', type_hint: Gdk.WindowTypeHint.DIALOG,
});
w.realize();
w.get_window().set_transient_for(GdkX11.X11Window.foreign_new_for_display(w.get_display(), Number(ARGV[0])));
if (ARGV[1] === 'gtk-app-id')
    w.get_window().set_utf8_property('_GTK_APPLICATION_ID', 'org.gnome.Settings');
w.connect('destroy', () => Gtk.main_quit());
w.show_all();
const sub = new Gtk.Window({
    default_width: 200, default_height: 120, title: 'rwc-foreign-sub', type_hint: Gdk.WindowTypeHint.DIALOG,
    transient_for: w,
});
sub.show_all();
Gtk.main();
