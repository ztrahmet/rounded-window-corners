// Evaluated inside the shell by run.sh. gdbus reads it as a GVariant string, so no backslash escapes.
const UUID = 'rounded-window-corners@ztrahmet.github.io';
const NAME = 'rounded-window-corners';

const rwcTest = {
    tracker: () => Main.extensionManager.lookup(UUID).stateObj._tracker,
    // On the window's picture while another effect bends it.
    effect: actor => [actor, ...actor.get_children()].map(a => a.get_effect(NAME)).find(Boolean),
    ours: actor => actor.get_effects().filter(e => e.get_name().startsWith(NAME)).length,
    rounded: actor => actor.get_effects().filter(e => e.get_name().startsWith(NAME) && e.enabled).length === 2,
    isX11: actor => actor.metaWindow.get_client_type() === Meta.WindowClientType.X11,
    isAdwaita: actor => /adwaita/i.test(actor.metaWindow.get_wm_class() || ''),

    // Mutter 48 took Meta.MaximizeFlags on maximize()/unmaximize(); mutter 49+ replaced them with 0-arg methods.
    maximize: win => win.set_maximize_flags ? win.maximize() : win.maximize(Meta.MaximizeFlags.BOTH),
    unmaximize: win => win.set_maximize_flags ? win.unmaximize() : win.unmaximize(Meta.MaximizeFlags.BOTH),
    tile: win => win.set_maximize_flags
        ? win.set_maximize_flags(Meta.MaximizeFlags.VERTICAL)
        : win.maximize(Meta.MaximizeFlags.VERTICAL),

    // Adds an effect that bends a window, as Compiz's do, but moves nothing.
    addStill(actor) {
        const {Clutter, GObject} = imports.gi;
        rwcTest.Still ??= GObject.registerClass(class Still extends Clutter.DeformEffect {
            vfunc_deform_vertex() {}
        });
        actor.add_effect_with_name('still', new rwcTest.Still());
    },

    // The same as the Shell resizes the window.
    bend(actor) {
        rwcTest.addStill(actor);
        global.window_manager.emit('size-changed', actor);
    },

    shouldRound(actor) {
        const win = actor.metaWindow;
        return win.get_window_type() === Meta.WindowType.NORMAL && !rwcTest.isAdwaita(actor) &&
            !(win.maximizedHorizontally && win.maximizedVertically) && !win.fullscreen;
    },

    // What decides whether a window is rounded, for when a check fails.
    state(actor) {
        const win = actor.metaWindow;
        const windows = rwcTest.tracker()._windows;
        const picture = actor.get_texture()?.get_preferred_size().slice(1).join('x');
        return `${win.get_title()} on ${rwcTest.isX11(actor) ? 'X11' : 'Wayland'}: type ${win.get_window_type()}, ` +
            `maximized ${win.maximizedHorizontally}/${win.maximizedVertically}, picture ${picture}, ` +
            `tracked ${windows.has(actor)}, toolkit ${windows.get(actor)?._toolkit}`;
    },

    // Every top-left radius the effects were given.
    radii: [],

    // Records what each effect was last given, to compare with its window.
    spy(effect) {
        const proto = Object.getPrototypeOf(effect);
        if (proto.rwcSpied)
            return;
        const update = proto.update;
        proto.update = function (...args) {
            this.rwcArgs = args;
            rwcTest.radii.push(args[1].radii[0]);
            return update.apply(this, args);
        };
        proto.rwcSpied = true;
    },

    // Empty when the effect's bounds match the window frame inside its buffer.
    boundsError(actor) {
        const effect = rwcTest.effect(actor);
        if (!effect || !effect.rwcArgs)
            return 'no recorded update';

        const win = actor.metaWindow;
        const f = win.get_frame_rect();
        const b = win.get_buffer_rect();
        const want = [f.x - b.x, f.y - b.y, f.x - b.x + f.width, f.y - b.y + f.height].map(v => v / effect.unit);
        const got = effect.rwcArgs[0];
        if (want.every((v, i) => Math.abs(v - got[i]) < 0.5))
            return '';
        return `${got.map(Math.round)} for ${want.map(Math.round)}`;
    },

    // Empty when what the effect last set from its window, as it changed, still matches the window.
    inputsError(actor) {
        const effect = rwcTest.effect(actor);
        let removal = 0;
        // Like the extension, this reads the app's buffer, kept until collected, for a hidden border, not mid-resize.
        if (effect._resizeTimeoutId) {
            removal = effect.borderRemoval;
        } else if (effect._borderWidth > 0) {
            const content = actor.get_texture();
            const buffer = content.get_texture();
            const [, width, height] = content.get_preferred_size();
            const appScale = Math.sqrt(buffer.get_width() * buffer.get_height() / (width * height));
            removal = effect._borderWidth + (appScale > 1 && appScale % 1 !== 0 ? 1 / appScale : 0);
        }
        const host = effect.get_actor();
        const scales = actor.peek_stage_views().map(view => view.get_scale());
        const picture = actor.get_children().find(c => c.constructor.$gtype.name.startsWith('MetaSurface'));
        const want = {
            texelScale: host.get_resource_scale() * effect.unit,
            smear: scales.length > 0 ? Number(Math.max(...scales) % 1 !== 0) : effect._smear,
            borderRemovalWidth: removal,
            pictureOpacity: host === picture ? 1 : picture.opacity / 255,
        };
        return Object.entries(want).filter(([name, value]) => effect._uniforms.get(name)[0] !== value)
            .map(([name, value]) => `${name} ${effect._uniforms.get(name)[0]} for ${value}`).join(', ');
    },

    // The shell serves DisplayConfig itself, so the calls must not block. In physical pixels, monitors are laid out as
    // by default before GNOME 50, which has a property for it instead of a setting.
    setScale(scale, physical = false) {
        const {Gio, GLib} = imports.gi;
        const call = (method, params, done) => Gio.DBus.session.call('org.gnome.Mutter.DisplayConfig',
            '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig', method, params, null, 0, -1, null,
            (bus, res) => done?.(bus.call_finish(res).deepUnpack()));
        call('GetCurrentState', null, ([serial, monitors, , {'supports-changing-layout-mode': changes}]) => {
            const [[connector], modes] = monitors[0];
            const mode = modes.find(m => 'is-current' in m[6]);
            const supported = mode[5].find(s => Math.abs(s - scale) < 0.01);
            call('ApplyMonitorsConfig', new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})',
                [serial, 1, [[0, 0, supported, 0, true, [[connector, mode[0], {}]]]],
                    changes ? {'layout-mode': new GLib.Variant('u', physical ? 2 : 1)} : {}]), null);
        });
    },

    // Stores a pixbuf of the top-left of monitor 0's next frame, or the error, in rwcTest.shot. It's the frame shown:
    // painted again off screen, windows count as still, and before Mutter 48.5 buffers can mix.
    capture(width = 500, height = 400) {
        const {Cogl, Gio, Shell} = imports.gi;
        rwcTest.shot = null;
        const view = global.stage.peek_stage_views()[0];
        rwcTest.shotScale = view.get_scale();
        const id = global.stage.connect('after-paint', (stage, painted) => {
            if (painted !== view)
                return;
            global.stage.disconnect(id);
            const [w, h] = [Math.round(width * rwcTest.shotScale), Math.round(height * rwcTest.shotScale)];
            const context = global.stage.context.get_backend().get_cogl_context();
            const texture = Cogl.Texture2D.new_with_format(context, w, h, Cogl.PixelFormat.RGBX_8888);
            const offscreen = Cogl.Offscreen.new_with_texture(texture);
            offscreen.allocate();
            view.get_framebuffer().blit(offscreen, 0, 0, 0, 0, w, h);
            Shell.Screenshot.composite_to_stream(texture, 0, 0, -1, -1, 1, null, 0, 0, 1,
                Gio.MemoryOutputStream.new_resizable(), (o, res) => {
                    try {
                        rwcTest.shot = Shell.Screenshot.composite_to_stream_finish(res);
                    } catch (e) {
                        rwcTest.shot = e;
                    }
                });
        });
        global.stage.queue_redraw();
    },

    // Worst (R - G) / 255 of the app's red border at the edges and bottom corners.
    borderShowing(actor) {
        const pixel = rwcTest.pixels();
        if (typeof pixel === 'string')
            return pixel;

        const s = rwcTest.shotScale;
        const f = actor.metaWindow.get_frame_rect();
        let worst = 0;
        const look = (x0, y0, w, h) => {
            for (let y = y0; y < y0 + h; y++) {
                for (let x = x0; x < x0 + w; x++) {
                    const [r, g, b] = pixel(x, y);
                    if (r + b > 127)
                        worst = Math.max(worst, (r - g) / 255);
                }
            }
        };
        const left = Math.floor(f.x * s);
        const right = Math.floor((f.x + f.width) * s);
        const bottom = Math.floor((f.y + f.height) * s);
        const corner = Math.ceil(20 * s);
        look(left - 3, Math.round((f.y + f.height / 2) * s), 9, 1);
        look(right - 5, Math.round((f.y + f.height / 2) * s), 9, 1);
        look(Math.round((f.x + f.width / 2) * s), bottom - 6, 1, 9);
        look(left - 2, bottom - corner, corner, corner + 2);
        look(right - corner + 2, bottom - corner, corner, corner + 2);
        return worst.toFixed(2);
    },

    // 'ok' when the capture shows the window's blue as the app draws it, which borderShowing() relies on.
    trueColors(actor) {
        const pixel = rwcTest.pixels();
        if (typeof pixel === 'string')
            return pixel;

        const s = rwcTest.shotScale;
        const f = actor.metaWindow.get_frame_rect();
        const [r, g, b] = pixel(Math.round((f.x + f.width / 2) * s), Math.round((f.y + f.height / 2) * s));
        return r < 16 && g < 16 && b > 239 ? 'ok' : `${r},${g},${b}`;
    },

    // The color at the middle of the window, as r,g,b.
    colorAt(actor) {
        const pixel = rwcTest.pixels();
        if (typeof pixel === 'string')
            return pixel;

        const s = rwcTest.shotScale;
        const f = actor.metaWindow.get_frame_rect();
        return pixel(Math.round((f.x + f.width / 2) * s), Math.round((f.y + f.height / 2) * s)).join();
    },

    // Six pixels across the window's left edge, from where mutter puts the window's picture on the monitor.
    leftEdge(actor) {
        const pixel = rwcTest.pixels();
        if (typeof pixel === 'string')
            return pixel;

        const s = rwcTest.shotScale;
        const f = actor.metaWindow.get_frame_rect();
        const b = actor.metaWindow.get_buffer_rect();
        const x = Math.round(b.x * s) + Math.floor((f.x - b.x) * s);
        const y = Math.round((f.y + f.height / 2) * s);
        return Array.from({length: 6}, (_, i) => pixel(x - 3 + i, y)).join();
    },

    // How much the shadow darkens the background 1 to 12 px left of the window.
    shadowShowing(actor) {
        const pixel = rwcTest.pixels();
        if (typeof pixel === 'string')
            return pixel;

        const s = rwcTest.shotScale;
        const f = actor.metaWindow.get_frame_rect();
        const y = Math.round((f.y + f.height / 2) * s);
        const light = x => pixel(Math.floor(x * s), y).reduce((sum, v) => sum + v, 0);
        const far = light(f.x - 45);
        return Array.from({length: 12}, (_, i) => ((far - light(f.x - 1 - i)) / far).toFixed(3)).join();
    },

    // Pixels kept from captures, by name.
    kept: {},

    // The inside of the window, away from its edges and title bar: [x1, y1, x2, y2].
    insideOf(actor) {
        const f = actor.metaWindow.get_frame_rect();
        return [f.x + 20, f.y + 60, f.x + f.width - 20, f.y + f.height - 20];
    },

    // The middle of the window's largest preview in the overview: [x1, y1, x2, y2].
    previewOf(actor) {
        let best = null;
        const walk = parent => parent.get_children().forEach(child => {
            if (child instanceof imports.gi.Clutter.Clone && child.source === actor) {
                const [x, y] = child.get_transformed_position();
                const [w, h] = child.get_transformed_size();
                if (Number.isFinite(w) && (!best || w > best[2] - best[0]))
                    best = [x, y, x + w, y + h];
            }
            walk(child);
        });
        walk(global.stage);
        const [x1, y1, x2, y2] = best;
        return [x1 + (x2 - x1) / 5, y1 + (y2 - y1) / 5, x2 - (x2 - x1) / 5, y2 - (y2 - y1) / 5];
    },

    // Keeps the pixels of an area of the last capture, given as [x1, y1, x2, y2].
    keep(name, [x1, y1, x2, y2]) {
        const pixel = rwcTest.pixels();
        if (typeof pixel === 'string')
            return pixel;
        const s = rwcTest.shotScale;
        const values = [];
        for (let y = Math.ceil(y1 * s); y < Math.floor(y2 * s); y++) {
            for (let x = Math.ceil(x1 * s); x < Math.floor(x2 * s); x++)
                values.push(...pixel(x, y));
        }
        rwcTest.kept[name] = values;
        return 'ok';
    },

    // Root mean square difference of two kept areas, out of 255.
    difference(a, b) {
        const [p, q] = [rwcTest.kept[a], rwcTest.kept[b]];
        if (!p || !q || p.length !== q.length)
            return 'unlike areas';
        let sum = 0;
        for (let i = 0; i < p.length; i++)
            sum += (p[i] - q[i]) ** 2;
        return Math.sqrt(sum / p.length).toFixed(2);
    },

    // The last capture as pixel(x, y) => [r, g, b], or why there is none.
    pixels() {
        const shot = rwcTest.shot;
        if (shot === null)
            return 'pending';
        if (!(shot instanceof imports.gi.GdkPixbuf.Pixbuf))
            return 'unsupported';
        const data = shot.read_pixel_bytes().toArray();
        const stride = shot.get_rowstride();
        const channels = shot.get_n_channels();
        return (x, y) => {
            const i = y * stride + x * channels;
            return [data[i], data[i + 1], data[i + 2]];
        };
    },

    // A window as Alt+Print saves it, painted on its own and read at once, in rwcTest.shot.
    captureWindow(actor) {
        const {Gio, Shell} = imports.gi;
        rwcTest.shot = null;
        rwcTest.shotScale = 1;
        Shell.Screenshot.composite_to_stream(actor.paint_to_content(null).get_texture(), 0, 0, -1, -1, 1, null, 0, 0, 1,
            Gio.MemoryOutputStream.new_resizable(), (o, res) => {
                try {
                    rwcTest.shot = Shell.Screenshot.composite_to_stream_finish(res);
                } catch (e) {
                    rwcTest.shot = e;
                }
            });
    },

    // The brightest channel of three pixels from x, y in monitor 0's next frame, 1 being SDR white, in rwcTest.bright.
    brightness(x, y) {
        const {Cogl, Gio, Shell} = imports.gi;
        rwcTest.bright = null;
        const view = global.stage.peek_stage_views()[0];
        const id = global.stage.connect('after-paint', (stage, painted) => {
            if (painted !== view)
                return;
            global.stage.disconnect(id);
            // A blit keeps the frame's floats, and a draw scales them into bytes, up to 8 times SDR white.
            const context = global.stage.context.get_backend().get_cogl_context();
            const floats = Cogl.Texture2D.new_with_format(context, 3, 1, Cogl.PixelFormat.RGBX_FP_16161616);
            const copy = Cogl.Offscreen.new_with_texture(floats);
            copy.allocate();
            view.get_framebuffer().blit(copy, x, y, 0, 0, 3, 1);
            const bytes = Cogl.Texture2D.new_with_size(context, 3, 1);
            const scaled = Cogl.Offscreen.new_with_texture(bytes);
            scaled.allocate();
            scaled.orthographic(0, 0, 3, 1, -1, 1);
            const pipeline = Cogl.Pipeline.new(context);
            pipeline.set_layer_texture(0, floats);
            pipeline.add_snippet(Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, '',
                'cogl_color_out = vec4(clamp(cogl_color_out.rgb / 8.0, 0.0, 1.0), 1.0);'));
            scaled.draw_textured_rectangle(pipeline, 0, 0, 3, 1, 0, 0, 1, 1);
            // Saving reads the texture without drawing what's queued for it.
            scaled.flush();
            Shell.Screenshot.composite_to_stream(bytes, 0, 0, -1, -1, 1, null, 0, 0, 1,
                Gio.MemoryOutputStream.new_resizable(), (o, res) => {
                    try {
                        const shot = Shell.Screenshot.composite_to_stream_finish(res);
                        const data = shot.read_pixel_bytes().toArray();
                        const channels = shot.get_n_channels();
                        const values = [0, 1, 2].flatMap(i => [0, 1, 2].map(c => data[i * channels + c]));
                        rwcTest.bright = (Math.max(...values) * 8 / 255).toFixed(2);
                    } catch (e) {
                        rwcTest.bright = e.message;
                    }
                });
        });
        global.stage.queue_redraw();
    },

    // The room must come just before the effect, or its framebuffer lacks it.
    roomError(actor) {
        const names = actor.get_effects().map(e => e.get_name());
        return names.indexOf(NAME) === names.indexOf(`${NAME}-room`) + 1 ? '' : `effects ${names}`;
    },

    // The least room the window's paint box leaves past its frame.
    room(actor) {
        const f = actor.metaWindow.get_frame_rect();
        const [ok, b] = actor.get_paint_box();
        if (!ok)
            return -1;
        return Math.round(Math.min(f.x - b.x1, f.y - b.y1, b.x2 - f.x - f.width, b.y2 - f.y - f.height));
    },

    // Checks every window against what the extension should be doing to it.
    audit() {
        const actors = global.get_window_actors();
        const problems = [];
        for (const actor of actors) {
            const name = actor.metaWindow.get_wm_class() || '?';
            if (actor.get_children().some(rwcTest.ours)) {
                problems.push(`${name} has the effect on a child`);
            } else if (!rwcTest.shouldRound(actor)) {
                if (rwcTest.rounded(actor))
                    problems.push(`${name} should not be rounded`);
            } else if (!rwcTest.rounded(actor)) {
                problems.push(`${name} is not rounded (${rwcTest.state(actor)})`);
            } else if (rwcTest.roomError(actor)) {
                problems.push(`${name} ${rwcTest.roomError(actor)}`);
            } else {
                const error = rwcTest.boundsError(actor);
                if (error)
                    problems.push(`${name} bounds ${error}`);
            }
        }
        // libadwaita windows are tracked too, so their switch applies live.
        const tracked = rwcTest.tracker()._windows.size;
        if (tracked !== actors.length)
            problems.push(`tracker holds ${tracked} windows for ${actors.length}`);
        return problems.join('; ') || 'ok';
    },
};
globalThis.rwcTest = rwcTest;
