// A window that draws its own shadow and blue card inside a clear margin it doesn't declare, as Tauri, Electron and Qt
// apps can.
imports.gi.versions.Gtk = '3.0';
const {Gtk} = imports.gi;
const Cairo = imports.cairo;
Gtk.init(null);
const MARGIN = 16;
const w = new Gtk.Window({default_width: 800, default_height: 600, title: 'rwc-self-drawn', app_paintable: true});
w.set_decorated(false);
w.set_visual(w.get_screen().get_rgba_visual());
w.connect('draw', (widget, cr) => {
    const width = widget.get_allocated_width();
    const height = widget.get_allocated_height();
    cr.setOperator(Cairo.Operator.SOURCE);
    cr.setSourceRGBA(0, 0, 0, 0);
    cr.paint();
    cr.setOperator(Cairo.Operator.OVER);
    // Faint at the edge, as toolkits' shadows are.
    for (let i = 0; i < MARGIN; i++) {
        cr.rectangle(i, i, width - 2 * i, height - 2 * i);
        cr.setSourceRGBA(0, 0, 0, 0.012);
        cr.fill();
    }
    cr.rectangle(MARGIN, MARGIN, width - 2 * MARGIN, height - 2 * MARGIN);
    cr.setSourceRGBA(0, 0, 1, 1);
    cr.fill();
    return true;
});
w.connect('destroy', () => Gtk.main_quit());
w.show_all();
Gtk.main();
