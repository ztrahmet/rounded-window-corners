#!/usr/bin/env bash
# Functional tests against a real headless GNOME Shell. The checks run inside the shell are in helpers.js.
set -u
UUID=rounded-window-corners@ztrahmet.github.io
EXT_SRC=${EXT_SRC:-/src}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=/tmp/rwc
PASS=0; FAIL=0
# What the test windows print.
CLIENTS=$ROOT/log/clients.log

rm -rf $ROOT; mkdir -p $ROOT/{config,cache,data/gnome-shell/extensions,log}
# Installing an extension compiles its settings schemas, which neither the source nor the package has.
EXT=$ROOT/data/gnome-shell/extensions/$UUID
cp -r "$EXT_SRC" $EXT
glib-compile-schemas --strict $EXT/schemas

# Flips unsafe mode so the harness can drive the shell over D-Bus.
H=$ROOT/data/gnome-shell/extensions/rwc-test-helper@local; mkdir -p $H
cat > $H/metadata.json <<'JSON'
{"name": "RWC Test Helper", "description": "Test only.", "uuid": "rwc-test-helper@local",
 "shell-version": ["48", "49", "50", "51"]}
JSON
cat > $H/extension.js <<'JS'
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
export default class TestHelper extends Extension {
    enable() { global.context.unsafe_mode = true; }
    disable() { global.context.unsafe_mode = false; }
}
JS

export XDG_CONFIG_HOME=$ROOT/config XDG_DATA_HOME=$ROOT/data XDG_CACHE_HOME=$ROOT/cache
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/1000}

EXTENSIONS="['$UUID', 'rwc-test-helper@local']" dbus-run-session -- bash -c '
  gsettings set org.gnome.shell disable-user-extensions false
  gsettings set org.gnome.shell enabled-extensions "$EXTENSIONS"
  gsettings set org.gnome.desktop.background picture-uri ""
  gsettings set org.gnome.desktop.interface enable-animations false
  gsettings set org.gnome.mutter experimental-features "[\"scale-monitor-framebuffer\"]" 2>/dev/null || true
  exec gnome-shell --headless --virtual-monitor 1920x1200 --wayland-display=rwc-ci
' > $ROOT/log/shell.log 2>&1 &
SHELL_JOB=$!

find_shell() {
  for d in /proc/[0-9]*; do
    [ "$(cat $d/comm 2>/dev/null)" = "gnome-shell" ] && { echo "${d#/proc/}"; return 0; }
  done
  return 1
}
for _ in $(seq 40); do SPID=$(find_shell) && break; sleep 1; done
if [ -z "${SPID:-}" ]; then
  echo "FATAL: gnome-shell did not start"; tail -25 $ROOT/log/shell.log; exit 1
fi
sleep 8
BUS=$(tr '\0' '\n' < /proc/$SPID/environ | grep '^DBUS_SESSION_BUS_ADDRESS=' | cut -d= -f2-)

ev() { DBUS_SESSION_BUS_ADDRESS=$BUS gdbus call --session --dest org.gnome.Shell \
        --object-path /org/gnome/Shell --method org.gnome.Shell.Eval "$1" 2>/dev/null; }
gset() { DBUS_SESSION_BUS_ADDRESS=$BUS gsettings "$@"; }
val() { ev "$1" | sed 's/^(true, .//; s/.)$//; s/^"//; s/"$//'; }
chk() { if [ "$2" = "$3" ]; then echo "  PASS  $1"; PASS=$((PASS+1));
        else echo "  FAIL  $1 (want '$2' got '$3')"; FAIL=$((FAIL+1)); fi; }
# Polls a JS expression for up to 15 s and prints its last value.
wait_for() {
  local want=$1 expr=$2 got=
  for _ in $(seq 75); do
    got=$(val "$expr")
    [ "$got" = "$want" ] && break
    sleep 0.2
  done
  printf '%s' "$got"
}
# Waits for the test's own setup, without which the checks would mean nothing.
need() {
  local got
  got=$(wait_for "$1" "$2")
  [ "$got" = "$1" ] && return
  echo "FATAL: $3 (want '$1' got '$got')"
  echo "  windows: $(val "global.get_window_actors().map(rwcTest.state).join('; ')")"
  tail -n 20 $CLIENTS $ROOT/log/shell.log
  exit 1
}
# Captures the screen, or the given width and height of it, and prints the measure a JS expression takes of it, or why
# there is none.
measure() {
  local got=
  ev "rwcTest.capture(${2:-}); 0" >/dev/null
  for _ in $(seq 50); do
    got=$(val "$1")
    [ "$got" != pending ] && break
    sleep 0.2
  done
  printf '%s' "$got"
}

# Test windows: Wayland GTK3, XWayland GTK3, libadwaita.
wl='global.get_window_actors().find(a=>a.metaWindow.get_client_type()!==Meta.WindowClientType.X11 &&
  /rwc|gjs/i.test(a.metaWindow.get_wm_class()||""))'
x11='global.get_window_actors().find(a=>a.metaWindow.get_client_type()===Meta.WindowClientType.X11)'
adw='global.get_window_actors().find(a=>/adwaita/i.test(a.metaWindow.get_wm_class()||""))'
windows='""+global.get_window_actors().length'
rounded() { echo "\"\"+rwcTest.rounded($1)"; }
# GJS can deadlock collecting a Gio.Settings while dconf delivers a change to it (GNOME/gjs!1134), so the settings of
# the disabled extension are collected at once, before the next change.
disable_ext() {
  ev "Main.extensionManager.disableExtension('$UUID'); 0" >/dev/null
  wait_for 2 "''+Main.extensionManager.lookup('$UUID').state" >/dev/null
  ev "imports.system.gc(); 0" >/dev/null
}

echo "$(gnome-shell --version)"
GNOME=$(gnome-shell --version | grep -oE '[0-9]+' | head -1)
ev "$(cat "$HERE/helpers.js"); 0" >/dev/null
if [ "$(val 'typeof rwcTest')" != "object" ]; then
  echo "FATAL: helpers.js did not load"; exit 1
fi
chk "extension enables cleanly" "1|none" \
  "$(wait_for '1|none' "const e=Main.extensionManager.lookup('$UUID'); \`\${e.state}|\${e.error||'none'}\`")"

# Re-sync while the new windows are still being probed, as a style change can; the libadwaita window must still be
# left alone.
ev "globalThis.rwcHook = global.display.connect('window-created', () => rwcTest.tracker()._syncAll()); 0" >/dev/null

CLIENT=/tests/integration/clients/bordered-gtk3.js
open_wl() { WAYLAND_DISPLAY=rwc-ci GDK_BACKEND=wayland gjs $CLIENT >> $CLIENTS 2>&1 & }
open_wl
WAYLAND_DISPLAY=rwc-ci GDK_BACKEND=wayland adwaita-1-demo >> $CLIENTS 2>&1 &
XDISPLAY=$(grep -oE 'public X11 display :[0-9]+' $ROOT/log/shell.log | tail -1 | grep -oE ':[0-9]+')
XAUTH=$(ls -t /run/user/1000/.mutter-Xwaylandauth.* 2>/dev/null | head -1)
open_x11() { DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH GDK_BACKEND=x11 gjs $CLIENT >> $CLIENTS 2>&1 & }
open_x11
need 3 "$windows" "the test windows did not open"
ev 'global.display.disconnect(rwcHook); Main.overview.hide(); 0' >/dev/null
echo "  windows: $(val 'global.get_window_actors().map(a=>a.metaWindow.get_wm_class()+"/"+
  (a.metaWindow.get_client_type()===Meta.WindowClientType.X11?"x11":"wl")).join(" ")')"

chk "non-libadwaita window is rounded" "true" "$(wait_for true "$(rounded "$wl")")"
chk "X11 window is rounded" "true" "$(wait_for true "$(rounded "$x11")")"
# Nothing to wait for when the answer is "never", so let the probes settle.
sleep 1
chk "libadwaita window is left alone" "false" "$(val "$(rounded "$adw")")"

# What the effect sets from its window as it changes must match the window whenever it's drawn, in every check below.
ev "globalThis.rwcInputs = '';
    globalThis.rwcInputsHook = global.stage.connect('after-paint', (stage, view) => {
      for (const a of global.get_window_actors()) {
        const drawn = rwcTest.effect(a)?.enabled && a.peek_stage_views().includes(view);
        const error = !rwcInputs && drawn && rwcTest.inputsError(a);
        if (error)
          rwcInputs = a.metaWindow.get_wm_class() + ': ' + error;
      }
    }); 0" >/dev/null

# Popups are never rounded, so they are neither probed nor tracked.
ev "globalThis.rwcPopups = [];
    globalThis.rwcHook = global.display.connect('window-created', (d, w) =>
      rwcPopups.push(\`\${w.get_window_type() === Meta.WindowType.NORMAL}/\${
        rwcTest.tracker()._windows.has(w.get_compositor_private())}\`)); 0" >/dev/null
POPOVER=/tests/integration/clients/popover-gtk4.js
WAYLAND_DISPLAY=rwc-ci GDK_BACKEND=wayland gjs $POPOVER >> $CLIENTS 2>&1 &
DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH GDK_BACKEND=x11 gjs $POPOVER >> $CLIENTS 2>&1 &
wait_for 7 "$windows" >/dev/null
# Each entry is normal/tracked.
chk "windows are tracked, their popups are not" "false/false,false/false,true/true,true/true" \
  "$(val 'global.display.disconnect(rwcHook); rwcPopups.sort().join()')"
ev 'global.get_window_actors().filter(a => a.metaWindow.get_title() === "rwc-popover")
    .forEach(a => a.metaWindow.delete(global.get_current_time())); 0' >/dev/null
need 3 "$windows" "the popover windows did not close"

ev "rwcTest.spy(rwcTest.effect($wl)); rwcTest.tracker()._syncAll(); 0" >/dev/null
chk "Wayland: effect bounds match the window frame" "ok" "$(wait_for ok "rwcTest.boundsError($wl) || 'ok'")"
chk "X11: effect bounds match the window frame" "ok" "$(wait_for ok "rwcTest.boundsError($x11) || 'ok'")"
# On X11 the effect goes on the window actor too, so it replaces mutter's own shadow.
chk "X11: effect on the window actor, not its surface" "true|0" \
  "$(val "const a=$x11; \`\${rwcTest.rounded(a)}|\${a.get_children().filter(rwcTest.ours).length}\`")"

# The look changes only after the app redraws (#12), so the same call must still see the old one.
for kind in Wayland X11; do
  a=$wl; [ $kind = X11 ] && a=$x11
  chk "$kind: maximizing keeps the rounding until the app redraws" "true" \
    "$(val "rwcTest.maximize($a.metaWindow); $(rounded "$a")")"
  chk "$kind: maximized: effect off" "false" "$(wait_for false "$(rounded "$a")")"
  chk "$kind: unmaximizing stays square until the app redraws" "false" \
    "$(val "rwcTest.unmaximize($a.metaWindow); $(rounded "$a")")"
  chk "$kind: unmaximized: effect restored at the right bounds" "true|ok" \
    "$(wait_for 'true|ok' "$(rounded "$a")+'|'+(rwcTest.boundsError($a) || 'ok')")"
done
chk "fullscreen keeps the rounding until the app redraws" "true" \
  "$(val "$wl.metaWindow.make_fullscreen(); $(rounded "$wl")")"
chk "fullscreen: effect off" "false" "$(wait_for false "$(rounded "$wl")")"
# mutter only scans a fullscreen window out directly when its paint box is the monitor.
chk "fullscreen: the paint box is the monitor" "ok" \
  "$(val "const a=$wl; const [, b]=a.get_paint_box();
     const m=global.display.get_monitor_geometry(a.metaWindow.get_monitor());
     const box=[b.x1, b.y1, b.x2, b.y2].map(Math.round);
     ''+box === ''+[m.x, m.y, m.x + m.width, m.y + m.height] ? 'ok' : ''+box")"
chk "leaving fullscreen stays square until the app redraws" "false" \
  "$(val "$wl.metaWindow.unmake_fullscreen(); $(rounded "$wl")")"
chk "unfullscreen: effect restored" "true" "$(wait_for true "$(rounded "$wl")")"

# An offscreen effect added later, like the Shell's dimmer, must come after ours or it cuts the shadow.
ev "$wl.add_effect_with_name('foreign-dimmer', new imports.gi.Clutter.BrightnessContrastEffect());
    rwcTest.maximize($wl.metaWindow); 0" >/dev/null
wait_for false "$(rounded "$wl")" >/dev/null
ev "rwcTest.unmaximize($wl.metaWindow); 0" >/dev/null
wait_for true "$(rounded "$wl")" >/dev/null
ours=rounded-window-corners-room,rounded-window-corners
chk "a later offscreen effect stays after ours" "$ours,foreign-dimmer" \
  "$(val "$wl.get_effects().map(e=>e.get_name()).join()")"
ev "$wl.remove_effect_by_name('foreign-dimmer'); 0" >/dev/null
# So must one the window already has when the extension is enabled, like the Shell's dimmer after unlocking.
disable_ext
ev "$wl.add_effect_with_name('earlier-dimmer', new imports.gi.Clutter.BrightnessContrastEffect()); 0" >/dev/null
ev "Main.extensionManager.enableExtension('$UUID'); 0" >/dev/null
chk "an earlier offscreen effect goes after ours" "$ours,earlier-dimmer" \
  "$(wait_for $ours,earlier-dimmer "$wl.get_effects().map(e=>e.get_name()).join()")"
# One that bends the window as the Shell moves or minimizes it, like Compiz's, must bend the finished window (#50). It
# can't say where it draws, which leaves no room for a shadow after it, so ours go on the window's picture meanwhile.
ev "const {Clutter, GObject} = imports.gi;
    const Bend = GObject.registerClass(class extends Clutter.DeformEffect {
      vfunc_deform_vertex(width, height, vertex) { vertex.x += 50; }
      vfunc_modify_paint_volume() { return false; }
    });
    globalThis.rwcLamp = global.window_manager.connect('unminimize', (wm, actor) =>
      actor.add_effect_with_name('bend', new Bend()));
    $wl.metaWindow.minimize(); 0" >/dev/null
wait_for false "''+$wl.visible" >/dev/null
ev "$wl.metaWindow.unminimize(); 0" >/dev/null
# The effects on the window, then on its picture.
order="[$wl, ...$wl.get_children()].map(a => a.get_effects().map(e=>e.get_name()).join()).join('|')"
# Whether both the buffer and the shader's map have the size Clutter gives them now, with its padding.
mapped="(() => { const e=rwcTest.tracker()._windows.get($wl)._effect, a=e.get_actor(), s=a.get_resource_scale();
  const v=a.get_paint_volume(), want=[v.get_width(), v.get_height()].map(size => Math.round(size) + 3);
  return [e.get_target_size().slice(1).map(size => size / s), e._uniforms.get('fboMap').slice(2)]
    .every(size => ''+size === ''+want); })()"
chk "an effect that bends the window bends the finished one" \
  "earlier-dimmer,bend|$ours|true" "$(wait_for "earlier-dimmer,bend|$ours|true" "$order+'|'+$mapped")"
mkdir -p $ROOT/config/gtk-4.0
printf 'window { box-shadow: 0 0 40px 20px red; }\n' > $ROOT/config/gtk-4.0/gtk.css
# Whether the window is drawn with room around it for the shadow.
grown="rwcTest.tracker()._windows.get($wl)._effect._uniforms.get('shadowShape0')[3]+'|'+$mapped"
roomy="(() => { const a=rwcTest.tracker()._windows.get($wl)._effect.get_actor();
  return a.get_paint_volume().get_width() > a.width; })()"
# Compiz's magic lamp aims by the window's size, so with room for a shadow it misses the icon (#62).
chk "restored, a window with a larger shadow is still bent at its own size" "20|true|false" \
  "$(wait_for '20|true|false' "$grown+'|'+$roomy")"
ev "rwcTest.bend($wl); 0" >/dev/null
chk "also when it's dragged before that ends" "20|true|false" "$(wait_for '20|true|false' "$grown+'|'+$roomy")"
ev "$wl.remove_effect_by_name('bend'); 0" >/dev/null
chk "and then it has room for that shadow" "20|true|true" "$(wait_for '20|true|true' "$grown+'|'+$roomy")"
ev "$wl.metaWindow.minimize(); 0" >/dev/null
wait_for false "''+$wl.visible" >/dev/null
chk "minimized by the Shell while bent, it keeps it" "false" \
  "$(val "''+rwcTest.tracker()._windows.get($wl)._minimizing")"
ev "$wl.metaWindow.unminimize(); 0" >/dev/null
chk "but not when another effect restores it" "20|true|false" "$(wait_for '20|true|false' "$grown+'|'+$roomy")"
ev "global.window_manager.disconnect(rwcLamp); $wl.remove_effect_by_name('bend'); 0" >/dev/null
rm $ROOT/config/gtk-4.0/gtk.css
ev "$wl.remove_effect_by_name('still'); 0" >/dev/null
chk "and ours are back before the window's other effects after it" \
  "$ours,earlier-dimmer||true" "$(wait_for "$ours,earlier-dimmer||true" "$order+'|'+$mapped")"
ev "$wl.remove_effect_by_name('earlier-dimmer'); 0" >/dev/null
# Wobbly windows start to bend one as it's maximized or dragged, before it changes.
ev "globalThis.rwcWobble = global.window_manager.connect('size-change', (wm, actor) => rwcTest.addStill(actor)); 0" \
  >/dev/null
chk "one that bends it as it's maximized bends the finished one" "still|$ours" \
  "$(val "rwcTest.maximize($wl.metaWindow); $order")"
ev "global.window_manager.disconnect(rwcWobble); $wl.remove_effect_by_name('still'); 0" >/dev/null
wait_for false "$(rounded "$wl")" >/dev/null
ev "rwcTest.unmaximize($wl.metaWindow); 0" >/dev/null
wait_for true "$(rounded "$wl")" >/dev/null
sprite="backend.get_pointer_sprite(global.stage)"
[ "$GNOME" = 48 ] && sprite="backend.get_default_seat().get_pointer(), null"
chk "and so does one that bends it as it's dragged" "still|$ours" \
  "$(val "const backend = global.stage.context.get_backend();
     const id = global.display.connect('grab-op-begin', (d, win) => rwcTest.addStill(win.get_compositor_private()));
     $wl.metaWindow.begin_grab_op(Meta.GrabOp.KEYBOARD_MOVING, $sprite, global.get_current_time(), null);
     global.display.disconnect(id); $order")"
ev "const {Clutter, GLib} = imports.gi;
    globalThis.rwcKeyboard = global.stage.context.get_backend().get_default_seat()
      .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED])
      rwcKeyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, state);
    $wl.remove_effect_by_name('still'); 0" >/dev/null
need false "''+global.display.is_grabbed()" "the drag did not end"
# A shader that opens or closes a window, added in place of the Shell's own animation like Burn My Windows does, must
# draw the finished window too.
ev "const {Clutter, Cogl, GObject, Shell} = imports.gi;
    const Opener = GObject.registerClass(Shell.GLSLEffect
      ? class Opener extends Shell.GLSLEffect { vfunc_build_pipeline() {} }
      : class Opener extends Clutter.ShaderEffect {
        vfunc_get_static_snippet() { return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, '', ''); }
      });
    rwcTest.Opener = Opener;
    rwcTest.shouldAnimate = Main.wm._shouldAnimateActor;
    Main.wm._shouldAnimateActor = actor => {
      actor.ease = () => {
        delete actor.ease;
        rwcTest.animated = actor;
        actor.add_effect_with_name('opener', new Opener());
      };
      return true;
    }; 0" >/dev/null
WAYLAND_DISPLAY=rwc-ci GDK_BACKEND=wayland gjs $CLIENT >> $CLIENTS 2>&1 &
ANIMATED=$!
animated="(a => a ? [a, ...a.get_children()].map(a => a.get_effects().map(e=>e.get_name()).join()).join('|') : '')(
  rwcTest.animated)"
chk "a shader that opens a window draws the finished one" "opener|$ours" "$(wait_for "opener|$ours" "$animated")"
ev "rwcTest.animate = Main.wm._shouldAnimateActor; Main.wm._shouldAnimateActor = rwcTest.shouldAnimate;
    rwcTest.animated.metaWindow.minimize(); 0" >/dev/null
wait_for false "''+rwcTest.animated.visible" >/dev/null
chk "also when it's minimized before that ends" "opener|$ours" "$(val "$animated")"
ev "rwcTest.animated.metaWindow.unminimize(); 0" >/dev/null
wait_for true "''+rwcTest.animated.visible" >/dev/null
ev "Main.wm._shouldAnimateActor = rwcTest.animate; rwcTest.animated.remove_effect_by_name('opener');
    Main.wm._mapWindowDone(global.window_manager, rwcTest.animated); 0" >/dev/null
chk "and ours are back on the window once it's open" "$ours|" "$(wait_for "$ours|" "$animated")"
ev "rwcTest.animated.metaWindow.delete(global.get_current_time()); 0" >/dev/null
chk "a shader that closes a window draws the finished one" "opener|$ours" "$(wait_for "opener|$ours" "$animated")"
ev "Main.wm._shouldAnimateActor = rwcTest.shouldAnimate;
    Main.wm._destroyWindowDone(global.window_manager, rwcTest.animated); delete rwcTest.animated; 0" >/dev/null
kill $ANIMATED
# One that another extension keeps on a window stays after ours, also when they are made anew.
ev "$wl.add_effect_with_name('stays', new rwcTest.Opener()); 0" >/dev/null
disable_ext
ev "Main.extensionManager.enableExtension('$UUID'); 0" >/dev/null
chk "a shader that stays on a window stays after ours" "$ours,stays|" "$(wait_for "$ours,stays|" "$order")"
ev "$wl.remove_effect_by_name('stays'); 0" >/dev/null

for size in "700 500" "900 650" "800 600"; do
  ev "$x11.metaWindow.move_resize_frame(true, 100, 100, ${size% *}, ${size#* }); 0" >/dev/null; sleep 0.3
done
chk "X11: bounds follow every resize" "ok" "$(wait_for ok "rwcTest.boundsError($x11) || 'ok'")"
# Spoil the bounds, then let only the app's picture report a new size: the bounds must recover.
ev "const a=$x11; const e=rwcTest.effect(a);
    e.update([0, 0, 1, 1], ...e.rwcArgs.slice(1));
    a.get_texture().emit('size-changed'); 0" >/dev/null
chk "X11: a late redraw re-syncs the bounds" "ok" "$(wait_for ok "rwcTest.boundsError($x11) || 'ok'")"
# Rendered in software, a window's buffers are the Shell's memory. JavaScript handed a paint would keep its buffers
# until a collection, so the Shell would grow with each size a resize passes through.
resize_memory() {
  ev "const rss = () => parseInt(new TextDecoder().decode(imports.gi.GLib.file_get_contents('/proc/self/status')[1])
        .split('VmRSS:')[1]);
      const win = ($1).metaWindow;
      imports.system.gc();
      const before = rss();
      const timeline = new imports.gi.Clutter.Timeline({duration: 2000, actor: global.stage});
      let frame = 0;
      timeline.connect('new-frame', () => win.move_resize_frame(true, 300, 200, 700 - 4 * (++frame % 30), 480));
      timeline.connect('completed', () => {
          rwcGrown = (rss() - before) >> 10;
      });
      globalThis.rwcGrown = null;
      globalThis.rwcTimeline = timeline;
      timeline.start(); 0" >/dev/null
  wait_for freed "rwcGrown === null ? 'resizing' : rwcGrown < 16 ? 'freed' : 'grew by ' + rwcGrown + ' MiB'"
}
chk "Wayland: resizing frees the window's old buffers" "freed" "$(resize_memory "$wl")"
ev "$wl.metaWindow.move_resize_frame(true, 300, 200, 640, 480); 0" >/dev/null
chk "Wayland: bounds follow a resize" "ok" "$(wait_for ok "rwcTest.boundsError($wl) || 'ok'")"

# A type change reaches an unfocused X11 window, which gets no other update for it (#16).
ev "$wl.metaWindow.activate(global.get_current_time()); 0" >/dev/null
wait_for false "''+$x11.metaWindow.appearsFocused" >/dev/null
XID=$(val "$x11.metaWindow.get_description().split(' ')[0]")
retype() { DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH xprop -id $XID -f _NET_WM_WINDOW_TYPE 32a \
        -set _NET_WM_WINDOW_TYPE _NET_WM_WINDOW_TYPE_$1; }
retype UTILITY
chk "X11: an unfocused window that becomes a utility window is not rounded" "false" \
  "$(wait_for false "$(rounded "$x11")")"
retype NORMAL
chk "X11: it is rounded again once it becomes a normal window" "true" "$(wait_for true "$(rounded "$x11")")"
# One that gets or loses mutter's title bar has a new picture, to which ours must move while an effect bends the window.
title_bar() { DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH xprop -id $XID -f _MOTIF_WM_HINTS 32c \
        -set _MOTIF_WM_HINTS "2, 0, $1, 0, 0"; }
ev "globalThis.rwcPicture = $x11.get_children()[0]; rwcTest.bend($x11); 0" >/dev/null
title_bar 1
chk "X11: a bent window that gets a new picture stays rounded" "true|true" \
  "$(wait_for 'true|true' "const [p] = $x11.get_children(); (p !== rwcPicture)+'|'+rwcTest.rounded(p)")"
chk "X11: and the opacity of its picture counts once" "1" \
  "$(val "$x11.get_children()[0].opacity = 128; ''+rwcTest.effect($x11).pictureOpacity")"
ev "$x11.get_children()[0].opacity = 255; $x11.remove_effect_by_name('still');
    delete globalThis.rwcPicture; 0" >/dev/null
title_bar 0
wait_for 'true|ok' "$(rounded "$x11")+'|'+(rwcTest.boundsError($x11) || 'ok')" >/dev/null

# The shader relies on Clutter's framebuffer padding, which no API exposes, so catch it changing.
chk "offscreen padding is still +3, and the effect has painted" "true|true" \
  "$(wait_for 'true|true' "const a=$wl; const r=rwcTest.effect(a).get_target_size();
     const v=a.get_paint_volume(); const s=a.get_resource_scale();
     \`\${r[0]}|\${r[1]===(Math.round(v.get_width())+3)*s && r[2]===(Math.round(v.get_height())+3)*s}\`")"

# gtk.css edits must reach the effect live. At a radius of 0 the window keeps its outline and shadow, as in libadwaita.
mkdir -p $ROOT/config/gtk-4.0
radii="\"\"+rwcTest.effect($wl).rwcArgs[1].radii"
printf 'window.csd { border-radius: 0px; }\n' > $ROOT/config/gtk-4.0/gtk.css
chk "a live gtk.css radius of 0 keeps the effect, with square corners" "true|0,0,0,0" \
  "$(wait_for 'true|0,0,0,0' "$(rounded "$wl")+'|'+$radii")"
printf 'window.csd { border-radius: 7px; }\n' > $ROOT/config/gtk-4.0/gtk.css
chk "a live gtk.css radius reaches the effect" "7,7,7,7" "$(wait_for 7,7,7,7 "$radii")"
printf 'window.csd { border-radius: 20px 20px 0 0; }\n' > $ROOT/config/gtk-4.0/gtk.css
chk "each corner keeps its own radius" "20,20,0,0" "$(wait_for 20,20,0,0 "$radii")"
rm -f $ROOT/config/gtk-4.0/gtk.css
chk "removing it restores libadwaita's radius" "15,15,15,15" "$(wait_for 15,15,15,15 "$radii")"
# A save has the style computed once, and touching the file doesn't.
ev "globalThis.rwcRuns = 0; const r = rwcTest.tracker()._styles; const refresh = r._refresh.bind(r);
    r._refresh = () => { rwcRuns++; return refresh(); }; 0" >/dev/null
printf 'window.csd { border-radius: 8px; }\n' > $ROOT/config/gtk-4.0/gtk.css
wait_for 8,8,8,8 "$radii" >/dev/null
touch $ROOT/config/gtk-4.0/gtk.css
sleep 1
chk "a gtk.css save has the style computed once, touching it doesn't" "1" "$(val "''+rwcRuns")"
# No window may show libadwaita's look before GTK has computed the one with gtk.css.
disable_ext
ev "rwcTest.radii = []; Main.extensionManager.enableExtension('$UUID'); 0" >/dev/null
chk "enabling draws windows with gtk.css from the start" "8" "$(wait_for 8 "[...new Set(rwcTest.radii)].join()")"
rm -f $ROOT/config/gtk-4.0/gtk.css
wait_for 15,15,15,15 "$radii" >/dev/null
# gtk.css and what it imports are followed through links, and from before they exist.
DOTS=$ROOT/dots; mkdir -p $DOTS/a $DOTS/b; CSS=$ROOT/config/gtk-4.0
css() { printf 'window.csd { border-radius: %spx; }\n' "$1"; }
follows() { chk "gtk.css: $1" "$2,$2,$2,$2" "$(wait_for "$2,$2,$2,$2" "$radii")"; }
css 1 > $DOTS/a/gtk.css; ln -s $DOTS/a/gtk.css $CSS/gtk.css; follows "a link to a file" 1
css 2 > $DOTS/a/gtk.css; follows "an edit of the file behind a link" 2
css 3 > $DOTS/a/new; mv $DOTS/a/new $DOTS/a/gtk.css; follows "the file behind a link replaced" 3
css 4 > $DOTS/b/gtk.css; ln -sfn $DOTS/b/gtk.css $CSS/gtk.css; follows "the link moved to another file" 4
rm -r $CSS; ln -s $DOTS/a $CSS; follows "a link to a folder" 3
css 5 > $DOTS/a/gtk.css; follows "an edit in a folder behind a link" 5
ln -sfn $DOTS/b $CSS; follows "the link moved to another folder" 4
rm $CSS; follows "the folder gone" 15
mkdir $CSS; sleep 1; css 6 > $CSS/gtk.css; follows "a folder and file made later" 6
printf '@import "colors/x.css";\n' > $CSS/gtk.css; follows "a missing import" 15
mkdir $CSS/colors; sleep 1; css 7 > $CSS/colors/x.css; follows "an import made later" 7
css 8 > $CSS/colors/x.css; follows "an edit of an import" 8
# The edit comes after GTK has read the import for the first time, and before the extension watches it.
ev "const r = rwcTest.tracker()._styles, use = r._use.bind(r);
    r._use = json => { r._use = use; GLib.file_set_contents('$CSS/colors/y.css', 'window.csd { border-radius: 10px; }');
      return use(json); }; 0" >/dev/null
css 9 > $CSS/colors/y.css; printf '@import "colors/y.css";\n' > $CSS/gtk.css
follows "an import edited while GTK computes the style" 10
ev "GLib.setenv('G_MESSAGES_DEBUG', 'all', true); 0" >/dev/null
css 11 > $CSS/gtk.css; follows "an edit while the Shell logs debug messages" 11
ev "GLib.unsetenv('G_MESSAGES_DEBUG'); 0" >/dev/null
printf 'window.csd:focus-within { border-radius: 12px; }\n' > $CSS/gtk.css
follows "a radius for a window with the focus in it" 12
printf 'window.csd { border-radius: 13px; } window.csd:backdrop { border-radius: 4px; }\n' > $CSS/gtk.css
chk "gtk.css: a radius of its own for a window without the focus" "13,4" \
  "$(wait_for 13,4 "[$wl,$x11].map(a=>rwcTest.effect(a).rwcArgs[1].radii[0]).join()")"
rm -r $CSS/gtk.css $CSS/colors $DOTS; wait_for 15,15,15,15 "$radii" >/dev/null

# The extension's own copy of libadwaita's style, which custom styles start from. libadwaita changed it in 1.8.
if [ "$GNOME" -gt 48 ]; then
  printf '%s\n' "import {LIBADWAITA} from 'file://$EXT/lib/customStyle.js';" \
    'print(JSON.stringify(JSON.parse(ARGV[0]).light) === JSON.stringify(LIBADWAITA));' > $ROOT/compare.js
  chk "the built-in copy is still libadwaita's style" "true" \
    "$(gjs -m $ROOT/compare.js "$(WAYLAND_DISPLAY=rwc-ci gjs -m $EXT/tools/window-style.js 0 blue 2>/dev/null)")"
fi

# Stopping ends a run and its GTK process, however busy.
printf 'import GLib from "gi://GLib"; new GLib.MainLoop(null, false).run();\n' > $ROOT/slow.js
ev "globalThis.rwcSlow = Object.create(rwcTest.tracker()._styles.constructor.prototype);
    rwcSlow._script = '$ROOT/slow.js'; rwcSlow._process = null;
    rwcSlow._system = imports.gi.St.Settings.get(); rwcSlow._refresh(); 0" >/dev/null
slow() { pgrep -fc "gjs -m $ROOT/slow.js"; }
for _ in $(seq 25); do [ "$(slow)" = 2 ] && break; sleep 0.1; done
STARTED=$(slow)
ev "rwcSlow._stop(); delete globalThis.rwcSlow; 0" >/dev/null
for _ in $(seq 25); do [ "$(slow)" = 0 ] && break; sleep 0.1; done
chk "stopping ends the process that computes the style" "2|0" "$STARTED|$(slow)"
rm -f $ROOT/slow.js

# libadwaita's values as the effect is given them, following the system settings.
outline="const [, l]=rwcTest.effect($wl).rwcArgs;
  \`\${l.radii[0]}|\${l.outlineWidth}|\${l.outlineOffset}|\${l.outlineColor.map(v=>v.toFixed(2))}\`"
chk "libadwaita: radius, outline and offset" "15|1|-1|1.00,1.00,1.00,0.07" \
  "$(wait_for '15|1|-1|1.00,1.00,1.00,0.07' "$outline")"
gset set org.gnome.desktop.a11y.interface high-contrast true
chk "high contrast: libadwaita's outline" "15|1|-1|1.00,1.00,1.00,0.30" \
  "$(wait_for '15|1|-1|1.00,1.00,1.00,0.30' "$outline")"
gset set org.gnome.desktop.a11y.interface high-contrast false
printf 'window { outline: 2px solid; }\n' > $ROOT/config/gtk-4.0/gtk.css
chk "an outline without a color takes the window's" "15|2|-1|0.00,0.00,0.02,0.80" \
  "$(wait_for '15|2|-1|0.00,0.00,0.02,0.80' "$outline")"
gset set org.gnome.desktop.interface color-scheme prefer-dark
chk "dark: the window's color is libadwaita's" "15|2|-1|1.00,1.00,1.00,1.00" \
  "$(wait_for '15|2|-1|1.00,1.00,1.00,1.00' "$outline")"
gset set org.gnome.desktop.interface color-scheme default

printf 'window { outline-color: red; }\n' > $ROOT/config/gtk-4.0/gtk.css
chk "a color name reaches the effect" "15|1|-1|1.00,0.00,0.00,1.00" \
  "$(wait_for '15|1|-1|1.00,0.00,0.00,1.00' "$outline")"
# The outline follows focus, as libadwaita's does (#17).
printf 'window { outline: 2px solid red; }\nwindow:backdrop { outline-color: blue; }\n' > $ROOT/config/gtk-4.0/gtk.css
ev "$wl.metaWindow.activate(global.get_current_time()); 0" >/dev/null
chk "focused: the focused outline" "15|2|-1|1.00,0.00,0.00,1.00" "$(wait_for '15|2|-1|1.00,0.00,0.00,1.00' "$outline")"
ev "$x11.metaWindow.activate(global.get_current_time()); 0" >/dev/null
chk "backdrop: the backdrop outline" "15|2|-1|0.00,0.00,1.00,1.00" \
  "$(wait_for '15|2|-1|0.00,0.00,1.00,1.00' "$outline")"
# libadwaita derives --accent-bg-color from the desktop's accent color.
printf 'window { outline-color: var(--accent-bg-color); }\n' > $ROOT/config/gtk-4.0/gtk.css
gset set org.gnome.desktop.interface accent-color teal
chk "the system accent color reaches the effect" "15|1|-1|0.13,0.56,0.64,1.00" \
  "$(wait_for '15|1|-1|0.13,0.56,0.64,1.00' "$outline")"
# libadwaita computes --accent-color with oklab().
printf 'window { outline-color: var(--accent-color); }\n' > $ROOT/config/gtk-4.0/gtk.css
chk "libadwaita's computed accent color reaches the effect" "15|1|-1|0.00,0.44,0.52,1.00" \
  "$(wait_for '15|1|-1|0.00,0.44,0.52,1.00' "$outline")"
printf 'window { outline-color: @accent_color; }\n' > $ROOT/config/gtk-4.0/gtk.css
# GTK 4.24, in GNOME 51, names the desktop's accent accent_color. Before, it is libadwaita's --accent-color.
ACCENT=0.13,0.56,0.64
[ "$GNOME" -lt 51 ] && ACCENT=0.00,0.44,0.52
chk "accent_color reaches the effect" "15|1|-1|$ACCENT,1.00" "$(wait_for "15|1|-1|$ACCENT,1.00" "$outline")"
gset reset org.gnome.desktop.interface accent-color
# A color only libadwaita itself defines.
printf 'window { outline-color: var(--brown-3); }\n' > $ROOT/config/gtk-4.0/gtk.css
chk "libadwaita's palette reaches the effect" "15|1|-1|0.60,0.42,0.27,1.00" \
  "$(wait_for '15|1|-1|0.60,0.42,0.27,1.00' "$outline")"

printf 'window { outline: 3px dashed red; }\n' > $ROOT/config/gtk-4.0/gtk.css
chk "a dashed outline is drawn solid" "15|3|-1|1.00,0.00,0.00,1.00" \
  "$(wait_for '15|3|-1|1.00,0.00,0.00,1.00' "$outline")"

printf 'window { box-shadow: 0 3px 9px 1px rgba(0,0,0,.5), 0 0 0 1px rgba(0,0,0,.75); }\n' \
  > $ROOT/config/gtk-4.0/gtk.css
layers="rwcTest.effect($wl).rwcArgs[1].slots.filter(s => s.color[3] > 0).map(s => s.shape.join(' ')).join('|')"
chk "each shadow layer keeps its own offset, in GTK's order" "0 3 1 4.5|0 0 1 0" \
  "$(wait_for '0 3 1 4.5|0 0 1 0' "$layers")"
# A wider shadow grows the window's framebuffer, which must be drawn again, not reused from before.
printf 'window { box-shadow: 0 8px 40px 12px rgba(0,0,0,.6); }\n' > $ROOT/config/gtk-4.0/gtk.css
chk "a wider shadow redraws an idle window at its new size" "true" \
  "$(wait_for true "const a=$wl; const r=rwcTest.effect(a).get_target_size();
     const v=a.get_paint_volume(); const s=a.get_resource_scale();
     ''+(r[1]===(Math.round(v.get_width())+3)*s && r[2]===(Math.round(v.get_height())+3)*s)")"

# libadwaita ignores the GTK theme, so the extension must too.
theme=$(for t in Yaru Arc-Dark Breeze; do [ -e /usr/share/themes/$t/gtk-4.0/gtk.css ] && echo $t && break; done)
if [ -z "$theme" ]; then
  echo "  SKIP  the GTK theme is ignored (needs one of the GTK 4 themes from the Containerfile)"
else
  gset set org.gnome.desktop.interface gtk-theme $theme
  printf 'window { outline-width: 3px; }\n' > $ROOT/config/gtk-4.0/gtk.css
  chk "the GTK theme is ignored" "15|3" \
    "$(wait_for '15|3' "const a=rwcTest.effect($wl).rwcArgs; a[1].radii[0]+'|'+a[1].outlineWidth")"
  gset reset org.gnome.desktop.interface gtk-theme
fi
rm -f $ROOT/config/gtk-4.0/gtk.css

# The settings apply live, as when the preferences change them.
SCHEMA=org.gnome.shell.extensions.rounded-window-corners-native
eset() { gset --schemadir $EXT/schemas set $SCHEMA "$@"; }
eget() { gset --schemadir $EXT/schemas get $SCHEMA "$@"; }
app_of() { val "imports.gi.Shell.WindowTracker.get_default().get_window_app(($1).metaWindow).get_id()"; }
WL_APP=$(app_of "$wl"); X11_APP=$(app_of "$x11"); ADW_APP=$(app_of "$adw")
# Whether the Wayland, X11 and libadwaita windows are rounded.
states="[$wl,$x11,$adw].map(rwcTest.rounded).join()"
eset round-libadwaita-apps true
chk "settings: Round libadwaita Apps rounds the libadwaita window" "true,true,true" \
  "$(wait_for true,true,true "$states")"
eset round-libadwaita-apps false
chk "settings: and turned off, leaves it alone again" "true,true,false" "$(wait_for true,true,false "$states")"

# Tiled and maximized windows take libadwaita's look for them: square, no outline, and only a 1 px line around a tiled
# window; maximized, nothing, so no effect at all.
look="(() => { const a = rwcTest.effect($wl).rwcArgs;
  return a[1].radii[0] + '|' + a[1].outlineWidth + '|' +
    a[1].slots.filter(s => s.color[3] > 0).map(s => s.shape.join(' ')).join(); })()"
ev "rwcTest.tile($wl.metaWindow); 0" >/dev/null
chk "a tiled window is square, with libadwaita's line for its outline and shadow" "true|0|0|0 0 1 0" \
  "$(wait_for 'true|0|0|0 0 1 0' "$(rounded "$wl")+'|'+$look")"
printf 'window.csd.tiled, window.csd.tiled-left { --window-radius: 6px; }\n' > $ROOT/config/gtk-4.0/gtk.css
chk "gtk.css can round tiled windows" "true|6|0|0 0 1 0" "$(wait_for 'true|6|0|0 0 1 0' "$(rounded "$wl")+'|'+$look")"
rm -f $ROOT/config/gtk-4.0/gtk.css
ev "rwcTest.maximize($wl.metaWindow); 0" >/dev/null
chk "a maximized window has no effect" "false" "$(wait_for false "$(rounded "$wl")")"
eset round-maximized true
chk "settings: a maximized window keeps its corners and outline, without a shadow" "true|15|1|" \
  "$(wait_for 'true|15|1|' "$(rounded "$wl")+'|'+$look")"
# Outside, its outline would be off the screen, or on the next monitor.
eset custom-style true; eset outline-width 3; eset outline-position "'outside'"
chk "settings: a maximized window's outline goes inside it" "3|-3" \
  "$(wait_for '3|-3' "const l=rwcTest.effect($wl).rwcArgs[1]; l.outlineWidth+'|'+l.outlineOffset")"
eset custom-style false; eset outline-width 1; eset outline-position "'inside'"
ev "rwcTest.tile($wl.metaWindow); rwcTest.unmaximize($wl.metaWindow); rwcTest.tile($wl.metaWindow); 0" >/dev/null
chk "settings: a tiled window keeps its corners and outline, with libadwaita's line" "true|15|1|0 0 1 0" \
  "$(wait_for 'true|15|1|0 0 1 0' "$(rounded "$wl")+'|'+$look")"
ev "rwcTest.maximize($wl.metaWindow); 0" >/dev/null
eset round-maximized false
chk "settings: and turned off, a maximized window loses it again" "false" "$(wait_for false "$(rounded "$wl")")"
ev "rwcTest.unmaximize($wl.metaWindow); 0" >/dev/null
wait_for true "$(rounded "$wl")" >/dev/null

# Shows or hides the overview and waits until it is still: true when shown, false when hidden.
overview() {
  ev "Main.overview.$1(); 0" >/dev/null
  need "$2" "Main.overview.animationInProgress ? 'moving' : ''+Main.overview.visible" "the overview did not $1"
}
overview show true
chk "settings: windows stay rounded in the overview" "true,true,false" "$(val "$states")"
eset round-overview false
chk "settings: with Round Overview Windows off, they are not, at once" "false,false,false" \
  "$(wait_for false,false,false "$states")"
# The overview's animations would blur them through the effect, so they stay as their apps draw them throughout.
ev "globalThis.rwcSeen = []; globalThis.rwcSeenIds = ['showing', 'hiding'].map(signal =>
      Main.overview.connect(signal, () => rwcSeen.push(signal + ' ' + $states))); 0" >/dev/null
overview hide false
chk "settings: and rounded again once the overview has hidden" "true,true,false" "$(wait_for true,true,false "$states")"
overview show true
chk "settings: and not again when it shows" "false,false,false" "$(wait_for false,false,false "$states")"
overview hide false
chk "settings: nor while the overview animates in or out" \
  "hiding false,false,false|showing false,false,false|hiding false,false,false" \
  "$(val "rwcSeenIds.forEach(id => Main.overview.disconnect(id)); rwcSeen.join('|')")"
eset round-overview true
# A maximized window can be rounded in the overview alone.
ev "rwcTest.maximize($wl.metaWindow); 0" >/dev/null
wait_for false "$(rounded "$wl")" >/dev/null
eset round-overview-maximized true
overview show true
chk "settings: Include maximized and tiled windows rounds a maximized window in the overview" "true|15|1|" \
  "$(val "$(rounded "$wl")+'|'+$look")"
overview hide false
chk "settings: and leaves it square on the desktop" "false" "$(val "$(rounded "$wl")")"
eset round-overview false
overview show true
chk "settings: nor does it round it with Round Overview Windows off" "false" "$(val "$(rounded "$wl")")"
overview hide false
eset round-overview true; eset round-overview-maximized false
ev "rwcTest.unmaximize($wl.metaWindow); 0" >/dev/null
wait_for true "$(rounded "$wl")" >/dev/null

eset blocklist "['$WL_APP']"
chk "settings: a blocklisted app is not rounded" "false,true,false" "$(wait_for false,true,false "$states")"
eset blocklist "[]"; eset blocklist-toolkits "['gtk3']"
chk "settings: nor are the apps of a blocklisted toolkit" "false,false,false" "$(wait_for false,false,false "$states")"
eset blocklist-toolkits "[]"; eset use-allowlist true; eset allowlist "['$WL_APP']"
chk "settings: with the allowlist, only its apps are rounded" "true,false,false" \
  "$(wait_for true,false,false "$states")"
eset allowlist "[]"; eset allowlist-toolkits "['libadwaita']"
chk "settings: an allowlisted toolkit is rounded whatever its switch" "false,false,true" \
  "$(wait_for false,false,true "$states")"
eset allowlist-toolkits "[]"; eset use-allowlist false

# Single windows, by class and title (#49). The Wayland and the X11 window have the same title.
WL_CLASS=$(val "$wl.metaWindow.get_wm_class()")
eset blocklist-windows "['$WL_CLASS\nrwc']"
chk "settings: a window blocklisted by its class and title is not rounded" "false,true,false" \
  "$(wait_for false,true,false "$states")"
eset blocklist-windows "['$WL_CLASS\nanother title', '\nrwc']"
chk "settings: without a class, every window with the title is" "false,false,false" \
  "$(wait_for false,false,false "$states")"
eset blocklist-windows "['$WL_CLASS\n']"
chk "settings: and without a title, every window of the class" "false,true,false" \
  "$(wait_for false,true,false "$states")"
eset blocklist-windows "['\nrwc-splash']"
wait_for true,true,false "$states" >/dev/null
retitle() {
  DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH GDK_BACKEND=x11 gjs -c '
    imports.gi.versions.Gdk = imports.gi.versions.GdkX11 = "3.0";
    const {Gdk, GdkX11} = imports.gi; Gdk.init([]); const display = Gdk.Display.get_default();
    GdkX11.X11Window.foreign_new_for_display(display, Number(ARGV[0])).set_title(ARGV[1]); display.sync();' \
    $XID "$1" 2>/dev/null
  need "$1" "$x11.metaWindow.title" "the X11 window's title did not change"
}
# Read at once, as below.
retitle rwc-splash
chk "settings: a window that takes a blocklisted title is not rounded" "false" "$(val "$(rounded "$x11")")"
retitle rwc
chk "settings: and it is rounded again once it loses it" "true" "$(val "$(rounded "$x11")")"
eset blocklist-windows "[]"; eset use-allowlist true; eset allowlist-windows "['$WL_CLASS\nrwc']"
chk "settings: with the allowlist, a window on it is rounded" "true,false,false" \
  "$(wait_for true,false,false "$states")"
eset allowlist-windows "[]"; eset use-allowlist false

# The preferences ask the Shell for a window over D-Bus, and get the one that is clicked.
pick() {
  DBUS_SESSION_BUS_ADDRESS=$BUS timeout 20 gdbus call --session --dest org.gnome.Shell \
    --object-path /io/github/ztrahmet/RoundedWindowCorners \
    --method io.github.ztrahmet.RoundedWindowCorners.PickWindow > $ROOT/picked 2>&1 &
  PICK=$!
  # Its cover takes a frame to span the screen.
  wait_for true "''+(global.stage.get_grab_actor()?.width === global.stage.width)" >/dev/null
}
# The pointer starts in the hot corner, which would hold it back or open the overview.
gset set org.gnome.desktop.interface enable-hot-corners false
need 0 "''+Main.layoutManager.hotCorners.length" "the hot corner did not turn off"
ev "$wl.metaWindow.activate(global.get_current_time()); const {Clutter, GLib} = imports.gi;
    globalThis.rwcAt = global.get_pointer();
    globalThis.rwcPointer = global.stage.context.get_backend().get_default_seat()
      .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    globalThis.rwcTouch = global.stage.context.get_backend().get_default_seat()
      .create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    globalThis.rwcMove = (x, y) => rwcPointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    const r = $wl.metaWindow.get_frame_rect();
    globalThis.rwcMiddle = [r.x + r.width / 2, r.y + r.height / 2];
    rwcMove(...rwcMiddle); 0" >/dev/null
# The pointer may already be over the window, and not move before the click.
sleep 0.5
pick
for state in PRESSED RELEASED; do
  ev "rwcPointer.notify_button(imports.gi.GLib.get_monotonic_time(), imports.gi.Clutter.BUTTON_PRIMARY,
        imports.gi.Clutter.ButtonState.$state); 0" >/dev/null
done
wait $PICK
chk "the preferences get the class and title of the window that is clicked" "('$WL_CLASS', 'rwc')" \
  "$(cat $ROOT/picked)"
pick
ev "rwcTouch.notify_touch_down(imports.gi.GLib.get_monotonic_time(), 0, ...rwcMiddle); 0" >/dev/null
ev "rwcTouch.notify_touch_up(imports.gi.GLib.get_monotonic_time(), 0); 0" >/dev/null
wait $PICK
chk "or of the one that is tapped, and the screen is free again" "('$WL_CLASS', 'rwc')|false" \
  "$(cat $ROOT/picked)|$(val "''+!!global.stage.get_grab_actor()")"
pick
FIRST=$PICK
pick
sleep 0.5
disable_ext
wait $FIRST
first=$?
wait $PICK
chk "a second pick ends the first, and disabling the extension the second" "0|('', '')|false" \
  "$first|$(cat $ROOT/picked)|$(val "''+!!global.stage.get_grab_actor()")"
ev "Main.extensionManager.enableExtension('$UUID'); rwcMove(rwcAt[0], rwcAt[1]); 0" >/dev/null
gset reset org.gnome.desktop.interface enable-hot-corners
wait_for true,true,false "$states" >/dev/null

# A Wine app is told by Wine's ntdll.so, before the toolkits it may load too: here a copy of zlib named like it.
mkdir -p $ROOT/wine/x86_64-unix
cp "$(ldconfig -p | awk '/libz\.so\.1 /{print $NF; exit}')" $ROOT/wine/x86_64-unix/ntdll.so
LD_PRELOAD=$ROOT/wine/x86_64-unix/ntdll.so WAYLAND_DISPLAY=rwc-ci GDK_BACKEND=wayland gjs $CLIENT >> $CLIENTS 2>&1 &
wine="global.get_window_actors().find(a=>a.metaWindow.get_pid()===$!)"
need true "!!($wine)" "the Wine window did not open"
eset blocklist-toolkits "['wine']"
chk "settings: Wine apps are a toolkit of their own" "false,true" \
  "$(wait_for false,true "[$wine,$wl].map(rwcTest.rounded).join()")"
eset blocklist-toolkits "[]"
ev "$wine.metaWindow.delete(global.get_current_time()); 0" >/dev/null
need false "''+!!($wine)" "the Wine window did not close"

# A window whose WM class changes moves to another app, and the lists must follow once the Shell has found it.
reclass() { DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH python3 -c '
import ctypes, sys
x = ctypes.CDLL("libX11.so.6")
class Hint(ctypes.Structure):
    _fields_ = [("res_name", ctypes.c_char_p), ("res_class", ctypes.c_char_p)]
x.XOpenDisplay.restype = ctypes.c_void_p
x.XSetClassHint.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(Hint)]
x.XCloseDisplay.argtypes = [ctypes.c_void_p]
d = x.XOpenDisplay(None)
x.XSetClassHint(d, int(sys.argv[1], 16), ctypes.byref(Hint(sys.argv[2].encode(), sys.argv[3].encode())))
x.XCloseDisplay(d)' "${3:-$XID}" "$1" "$2"; }
X11_CLASS=($(val "const w=$x11.metaWindow; w.get_wm_class_instance()+' '+w.get_wm_class()"))
x11_app="imports.gi.Shell.WindowTracker.get_default().get_window_app($x11.metaWindow).get_id()"
ev "$wl.metaWindow.activate(global.get_current_time()); 0" >/dev/null
eset blocklist "['org.gnome.Settings.desktop']"
reclass org.gnome.Settings org.gnome.Settings
need org.gnome.Settings.desktop "$x11_app" "the X11 window did not move to org.gnome.Settings.desktop"
# Read at once: the window syncs in the same signal as the Shell's change, and a later unrelated sync would hide a
# missed one.
chk "settings: a window that becomes a blocklisted app is not rounded" "false" "$(val "$(rounded "$x11")")"
reclass "${X11_CLASS[@]}"
need "$X11_APP" "$x11_app" "the X11 window did not move back to its own app"
chk "settings: and it is rounded again once it changes back" "true" "$(val "$(rounded "$x11")")"
eset blocklist "[]"

# The Shell gives a dialog from another process, like the file chooser portal's, and that dialog's own dialog the app
# they are over; their own app's settings apply.
FOREIGN=/tests/integration/clients/foreign-dialog-gtk3.js
DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH GDK_BACKEND=x11 gjs $FOREIGN $XID >> $CLIENTS 2>&1 &
foreign='global.get_window_actors().find(a=>a.metaWindow.get_title()==="rwc-foreign")'
sub='global.get_window_actors().find(a=>a.metaWindow.get_title()==="rwc-foreign-sub")'
# The apps the Shell gives the dialog and its own dialog, once both are over the X11 window.
dialog_apps="const d=($foreign)?.metaWindow, s=($sub)?.metaWindow, shell=imports.gi.Shell.WindowTracker.get_default();
  d?.get_transient_for() === ($x11).metaWindow && s?.get_transient_for() === d ?
    [d, s].map(w => shell.get_window_app(w).get_id()).join() : 'none'"
need "$X11_APP,$X11_APP" "$dialog_apps" \
  "the Shell did not give the foreign dialog and its own dialog the X11 window's app"
dialogs="[$x11,$foreign,$sub].map(rwcTest.rounded).join()"
eset blocklist "['$X11_APP']"
chk "settings: a foreign dialog, and its own dialog, do not follow the app they are over onto the blocklist" \
  "false,true,true" "$(wait_for false,true,true "$dialogs")"
eset blocklist "['org.gnome.Settings.desktop']"
chk "settings: but follow their own app onto it" "true,false,false" "$(wait_for true,false,false "$dialogs")"
eset blocklist "[]"
eset app-styles "{'$X11_APP': {'custom-style': <true>, 'corner-radius': <21>}}"
chk "settings: nor take that app's style" "21,15,15" \
  "$(wait_for 21,15,15 "[$x11,$foreign,$sub].map(a=>rwcTest.effect(a).rwcArgs[1].radii[0]).join()")"
eset app-styles "{}"
FOREIGN_XID=$(val "($foreign).metaWindow.get_description().split(' ')[0]")
# Change class first, then instance: mutter 51.1 short-circuits res_name when res_class also changes.
reclass Gjs Gjs $FOREIGN_XID
need Gjs "($foreign).metaWindow.get_wm_class()" "the foreign dialog's WM class did not change"
reclass org.gnome.Settings Gjs $FOREIGN_XID
need org.gnome.Settings "($foreign).metaWindow.get_wm_class_instance()" \
  "the foreign dialog's WM class instance did not change"
eset blocklist "['org.gnome.Settings.desktop']"
chk "settings: a foreign dialog matched by its WM class instance follows its own app onto the blocklist" \
  "true,false,false" "$(wait_for true,false,false "$dialogs")"
eset blocklist "[]"
ev "($foreign).metaWindow.delete(global.get_current_time()); 0" >/dev/null
need 3 "$windows" "the foreign dialog did not close"
DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH GDK_BACKEND=x11 gjs $FOREIGN $XID gtk-app-id >> $CLIENTS 2>&1 &
need "$X11_APP,$X11_APP" "$dialog_apps" \
  "the Shell did not give the GTK application ID foreign dialog the X11 window's app"
eset blocklist "['org.gnome.Settings.desktop']"
chk "settings: a foreign dialog matched by its GTK application ID follows its own app onto the blocklist" \
  "true,false,false" "$(wait_for true,false,false "$dialogs")"
eset blocklist "[]"
ev "($foreign).metaWindow.delete(global.get_current_time()); 0" >/dev/null
need 3 "$windows" "the GTK application ID foreign dialog did not close"

eset custom-style true; eset corner-radius 9
eset outline-color "'rgb(255,0,0)'"; eset outline-opacity 0.5
chk "settings: the custom style reaches the effect" "9|1|-1|1.00,0.00,0.00,0.50" \
  "$(wait_for '9|1|-1|1.00,0.00,0.00,0.50' "$outline")"
eset outline-position "'outside'"
chk "settings: the outline position reaches the effect" "9|1|0|1.00,0.00,0.00,0.50" \
  "$(wait_for '9|1|0|1.00,0.00,0.00,0.50' "$outline")"
eset outline-position "'inside'"
eset outline-accent true
ev "$wl.metaWindow.activate(global.get_current_time()); 0" >/dev/null
chk "settings: the focused window gets the accent outline" "9|2|-1|0.21,0.52,0.89,1.00" \
  "$(wait_for '9|2|-1|0.21,0.52,0.89,1.00' "$outline")"
gset set org.gnome.desktop.interface accent-color teal
chk "settings: it follows the system accent color" "9|2|-1|0.13,0.56,0.64,1.00" \
  "$(wait_for '9|2|-1|0.13,0.56,0.64,1.00' "$outline")"
gset reset org.gnome.desktop.interface accent-color
ev "$x11.metaWindow.activate(global.get_current_time()); 0" >/dev/null
chk "settings: and an unfocused window keeps the custom one" "9|1|-1|1.00,0.00,0.00,0.50" \
  "$(wait_for '9|1|-1|1.00,0.00,0.00,0.50' "$outline")"
eset outline-accent false
# libadwaita's layers would show as shadows of their own once moved or sharpened (#53).
shadows="rwcTest.effect($wl).rwcArgs[1].shadow.map(l=>[l.dy, l.blur].map(Math.round).join()).join('|')"
chk "settings: the custom style starts with libadwaita's shadow" "0,10|0,0" "$(wait_for '0,10|0,0' "$shadows")"
eset shadow-distance 20
chk "settings: and draws a single one once its distance changes" "20,10" "$(wait_for 20,10 "$shadows")"
eset shadow-distance 0
chk "settings: until it is set back" "0,10|0,0" "$(wait_for '0,10|0,0' "$shadows")"
# With the custom style gtk.css is not read, and an edit made meanwhile counts once it is off again.
radius="''+rwcTest.effect($wl).rwcArgs[1].radii[0]"
printf 'window.csd { border-radius: 7px; }\n' > $ROOT/config/gtk-4.0/gtk.css
sleep 1.5
chk "settings: the custom style stops reading gtk.css" "9|null" "$(val "$radius+'|'+rwcTest.tracker()._styles")"
eset custom-style false
chk "settings: and turned off, gtk.css counts again" "7" "$(wait_for 7 "$radius")"
rm -f $ROOT/config/gtk-4.0/gtk.css
eset custom-style true
wait_for 9 "$radius" >/dev/null

# The test windows are GTK 3, whose toolkit is listed out of the box with the border left alone.
eset toolkit-styles "{}"
eset border-method "'clip'"; eset border-width 3
chk "settings: the border method reaches the effect" "clip|3" \
  "$(wait_for 'clip|3' "rwcTest.effect($wl).rwcArgs.slice(2, 4).join('|')")"
# So would reading the app's buffer with each picture for the border it hides.
chk "Wayland: resizing a window whose border is hidden frees its old buffers" "freed" "$(resize_memory "$wl")"
# Disabling the extension while the scale read after a resize is pending removes its timeout.
ev "const {GLib} = imports.gi, effect = rwcTest.effect($wl);
    globalThis.rwcTimeout = 0;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
      if (!effect._resizeTimeoutId)
        return GLib.SOURCE_CONTINUE;
      rwcTimeout = effect._resizeTimeoutId;
      Main.extensionManager.disableExtension('$UUID');
      return GLib.SOURCE_REMOVE;
    });
    const w = ($wl).metaWindow, f = w.get_frame_rect();
    w.move_resize_frame(true, f.x, f.y, f.width, f.height - 10); 0" >/dev/null
wait_for 2 "''+Main.extensionManager.lookup('$UUID').state" >/dev/null
ev "imports.system.gc(); 0" >/dev/null
chk "disabling mid-resize removes the resize timeout" "removed" \
  "$(val "!rwcTimeout ? 'none started' :
    imports.gi.GLib.MainContext.default().find_source_by_id(rwcTimeout) ? 'pending' : 'removed'")"
ev "Main.extensionManager.enableExtension('$UUID'); 0" >/dev/null
wait_for 'clip|3' "rwcTest.rounded($wl) && rwcTest.effect($wl).rwcArgs?.slice(2, 4).join('|')" >/dev/null
# The outline covers the app's border, so drop it to measure the border alone.
eset outline-width 0
ev "const w = ($wl).metaWindow; w.move_resize_frame(true, 40, 40, 400, 300);
    w.activate(global.get_current_time()); 0" >/dev/null
wait_for ok "rwcTest.boundsError($wl) || 'ok'" >/dev/null
border_with() {
  eset border-method "'$1'"
  wait_for "$1" "rwcTest.effect($wl).rwcArgs[2]" >/dev/null
  sleep 0.5
  measure "rwcTest.borderShowing($wl)"
}
border_off=$(border_with off)
border_clip=$(border_with clip)
# Some renderers capture the screen in other colors than the app draws, which the border measures can't read.
colors=$(measure "rwcTest.trueColors($wl)")
if [ "$border_off" = unsupported ]; then
  echo "  SKIP  settings: Off shows the app's border and Clip cuts it off (needs --privileged)"
elif [ "$colors" != ok ]; then
  echo "  SKIP  settings: Off shows the app's border and Clip cuts it off" \
    "(the capture shows the window's blue as $colors)"
else
  chk "settings: Off shows the app's border and Clip cuts it off" "shown|hidden" \
    "$(awk -v o=$border_off -v c=$border_clip \
      'BEGIN { print ((o > 0.5) ? "shown" : "hidden " o) "|" ((c < 0.05) ? "hidden" : "showing " c) }')"
fi

eset toolkit-styles "{'gtk3': {'custom-style': <true>, 'corner-radius': <4>}}"
eset app-styles "{'$X11_APP': {'custom-style': <true>, 'corner-radius': <21>}, '$ADW_APP': {}}"
entries="[$wl,$x11,$adw].map(a=>rwcTest.rounded(a) && rwcTest.effect(a).rwcArgs[1].radii[0]).join()"
# The X11 app's own style comes before its toolkit's, and an entry doesn't round the libadwaita app; its switch does.
chk "settings: app and toolkit styles come before the general one" "4,21,false" "$(wait_for 4,21,false "$entries")"
eset round-libadwaita-apps true
chk "settings: and the libadwaita app's entry styles it once its switch is on" "4,21,9" "$(wait_for 4,21,9 "$entries")"
eset window-styles "{'$WL_CLASS\n': {'custom-style': <true>, 'corner-radius': <30>},
  '$WL_CLASS\nrwc': {'custom-style': <true>, 'corner-radius': <25>}}"
chk "settings: a window's style comes before its app's and toolkit's, and with a title before its class's" "25,21,9" \
  "$(wait_for 25,21,9 "$entries")"
eset window-styles "{'\nrwc': {'custom-style': <true>, 'corner-radius': <30>},
  '$WL_CLASS\nrwc': {'custom-style': <true>, 'corner-radius': <25>}}"
chk "settings: and one with a class and title before one with the title alone" "25,30,9" \
  "$(wait_for 25,30,9 "$entries")"
eset window-styles "{'\nrwc-splash': {'custom-style': <true>, 'corner-radius': <25>}}"
wait_for 4,21,9 "$entries" >/dev/null
retitle rwc-splash
chk "settings: a window that takes a title with a style takes the style" "4,25,9" "$(val "$entries")"
retitle rwc
eset window-styles "{'\nrwc': {'custom-style': <true>, 'outline-accent': <true>}}"
ev "$wl.metaWindow.activate(global.get_current_time()); 0" >/dev/null
accent="rwcTest.effect($wl).rwcArgs[1].outlineColor.map(v=>v.toFixed(2)).join()"
wait_for 0.21,0.52,0.89,1.00 "$accent" >/dev/null
gset set org.gnome.desktop.interface accent-color teal
chk "settings: and a window's style follows the system accent color" "0.13,0.56,0.64,1.00" \
  "$(wait_for 0.13,0.56,0.64,1.00 "$accent")"
gset reset org.gnome.desktop.interface accent-color
eset window-styles "{}"
# Values of the wrong type or out of range keep their defaults.
eset toolkit-styles \
  "{'gtk3': {'custom-style': <true>, 'corner-radius': <'4'>, 'outline-width': <99>, 'outline-position': <'nowhere'>}}"
chk "settings: an app or toolkit style's invalid values keep their defaults" "15|1|-1" \
  "$(wait_for '15|1|-1' "const a = rwcTest.effect($wl).rwcArgs;
    a[1].radii[0] + '|' + a[1].outlineWidth + '|' + a[1].outlineOffset")"
eset toolkit-styles "{'gtk3': {'custom-style': <true>, 'corner-radius': <4>}}"
# Marks the effects, so the next check sees only those made after enabling again.
ev "[$wl,$x11,$adw].forEach(a => { rwcTest.effect(a).rwcStale = true; }); 0" >/dev/null
disable_ext
ev "Main.extensionManager.enableExtension('$UUID'); 0" >/dev/null
chk "settings: they apply again after disable and enable" "4,21,9" \
  "$(wait_for 4,21,9 "[$wl,$x11,$adw].map(a=>rwcTest.rounded(a) && !rwcTest.effect(a).rwcStale &&
    rwcTest.effect(a).rwcArgs[1].radii[0]).join()")"

gset --schemadir $EXT/schemas reset-recursively $SCHEMA
chk "settings: resetting them all restores libadwaita's style" "15,15,false" \
  "$(wait_for 15,15,false "[$wl,$x11,$adw].map(a=>rwcTest.rounded(a) && rwcTest.effect(a).rwcArgs[1].radii[0]).join()")"
borders="[$wl,$x11].map(a=>rwcTest.effect(a).rwcArgs[2]).join()"
chk "settings: GTK 3 apps start with their border left alone" "off,off" "$(wait_for off,off "$borders")"
eset app-styles "{'$WL_APP': {}}"
chk "settings: an app's style inherits how its toolkit hides the border" "off,off" "$(wait_for off,off "$borders")"
eset app-styles "{'$WL_APP': {'border-method': <'clip'>}}"
chk "settings: until it sets its own" "clip,off" "$(wait_for clip,off "$borders")"
eset app-styles "{}"
eset toolkit-styles "{}"
# Maximized with a hidden border, the disabled effect must not read the app's buffer on every frame.
wait_for extend "rwcTest.effect($wl).rwcArgs[2]" >/dev/null
ev "rwcTest.maximize(($wl).metaWindow); 0" >/dev/null
wait_for false "$(rounded "$wl")" >/dev/null
chk "a maximized window with a hidden border does not read its buffer on damage" "0" \
  "$(val "const a=$wl, e=rwcTest.effect(a), orig=e._setAppBlur.bind(e); let n=0;
     e._setAppBlur=()=>{n++; return orig();}; a.emit('damaged'); a.emit('damaged'); e._setAppBlur=orig; ''+n")"
ev "rwcTest.unmaximize(($wl).metaWindow); 0" >/dev/null
wait_for true "$(rounded "$wl")" >/dev/null
# A wide border is hidden with pixels from further inside than the area the app says it drew.
eset border-width 8
wait_for 8 "''+rwcTest.effect($wl)._borderWidth" >/dev/null
chk "a window with a wide hidden border is drawn whole when its app draws" "1" \
  "$(val "const a=$wl; let n=0; a.queue_redraw=()=>{n++;}; a.emit('damaged'); delete a.queue_redraw; ''+n")"
eset border-width 1

# At fractional scales the app's border must stay hidden at every position (#10), and the window's edge look the same,
# as mutter moves a Wayland window's picture onto whole pixels. The others are hidden, as they would show beside it.
monitor_scale="''+global.display.get_monitor_scale(0)"
smear="''+rwcTest.effect($wl)._smear"
ev "const b=$wl; for (const a of global.get_window_actors()) if (a !== b) a.metaWindow.minimize(); 0" >/dev/null
ev "rwcTest.bend($wl); rwcTest.setScale(1.25); 0" >/dev/null
chk "a window follows the monitor's scale while it's bent" "1.25|ok" \
  "$(wait_for '1.25|ok' "$wl.peek_stage_views()[0].get_scale()+'|'+(rwcTest.inputsError($wl) || 'ok')")"
ev "$wl.remove_effect_by_name('still'); 0" >/dev/null
for sharp in false true; do
  eset sharp-windows $sharp
  mode=$([ $sharp = true ] && echo ' with Keep Windows Sharp')
  for scale in 1.25 1.5; do
    ev "rwcTest.setScale($scale); 0" >/dev/null
    wait_for $scale "$monitor_scale" >/dev/null
    # Half a second after a resize, how much of the border is hidden is set. Mutter moves the picture with the window.
    ev "($wl).metaWindow.move_resize_frame(true, 44, 40, 400, 300); 0" >/dev/null
    sleep 1
    worst=0
    edges=
    for x in 40 41 42 43; do
      ev "const w = ($wl).metaWindow; w.move_resize_frame(true, $x, 40, 400, 300);
          w.activate(global.get_current_time()); 0" >/dev/null
      wait_for ok "rwcTest.boundsError($wl) || 'ok'" >/dev/null
      sleep 0.5
      shown=$(measure "rwcTest.borderShowing($wl)")
      [ "$shown" = unsupported ] && break
      worst=$(awk -v a=$worst -v b=$shown 'BEGIN { print (b > a) ? b : a }')
      edges="$edges[$(val "rwcTest.leftEdge($wl)")],"
    done
    if [ $sharp = false ]; then
      chk "at $scale: smear handling is on and the bounds match" "1|ok" \
        "$(val "$smear+'|'+(rwcTest.boundsError($wl) || 'ok')")"
    else
      chk "at $scale$mode: the sharp effect draws the window and the bounds match" "true|ok" \
        "$(val "''+$wl.get_effect('rounded-window-corners-sharp').enabled+'|'+(rwcTest.boundsError($wl) || 'ok')")"
    fi
    if [ "$shown" = unsupported ]; then
      echo "  SKIP  at $scale$mode: the app's border stays hidden and its edge the same (needs --privileged)"
    elif [ "$colors" != ok ]; then
      echo "  SKIP  at $scale$mode: the app's border stays hidden (the capture shows the window's blue as $colors)"
    else
      chk "at $scale$mode: the app's border stays hidden at every position" "ok" \
        "$(awk -v w=$worst 'BEGIN { print (w < 0.05) ? "ok" : "showing " w }')"
    fi
    [ "$shown" = unsupported ] || chk "at $scale$mode: the window's edge looks the same at every position" "same" \
      "$(val "const [first, ...others] = [$edges];
         const d = Math.max(...others.flatMap(edge => edge.map((v, i) => Math.abs(v - first[i]))));
         d < 8 ? 'same' : 'differs by ' + d")"
  done
done
ev "global.get_window_actors().forEach(a => a.metaWindow.unminimize()); 0" >/dev/null
eset sharp-windows false
ev "rwcTest.setScale(1); 0" >/dev/null
wait_for 1 "$monitor_scale" >/dev/null
chk "back at 100%: smear handling is off" "0" "$(wait_for 0 "$smear")"

# As in CSS, the outline around a square corner is square too, and a radius that doesn't fit the window is cut to half
# of it, in the shadow as well.
eset custom-style true; eset corner-radius 0; eset outline-width 8; eset outline-position "'outside'"
eset outline-color "'rgb(255,0,0)'"; eset outline-opacity 1.0
wait_for 0,8 "const [, l]=rwcTest.effect($wl).rwcArgs; l.radii[0]+','+l.outlineWidth" >/dev/null
sleep 0.5
chk "the outline around a square window has square corners" "255,0,0" \
  "$(measure "const f=($wl).metaWindow.get_frame_rect(), pixel=rwcTest.pixels();
     typeof pixel === 'string' ? pixel : pixel(f.x - 7, f.y + f.height + 6).join()")"
eset outline-width 0; eset shadow-opacity 1.0
ev "($wl).metaWindow.move_resize_frame(true, 40, 100, 400, 80); 0" >/dev/null
for radius in 40 48; do
  eset corner-radius $radius
  wait_for "$radius|80|ok" "rwcTest.effect($wl).rwcArgs[1].radii[0]+'|'+
    ($wl).metaWindow.get_frame_rect().height+'|'+(rwcTest.boundsError($wl) || 'ok')" >/dev/null
  sleep 0.5
  measure "rwcTest.keep('radius-$radius', [20, 90, 60, 190])" >/dev/null
done
chk "a radius of more than half a window draws the shadow of half of it" "same" \
  "$(val "const d = rwcTest.difference('radius-48', 'radius-40'); d < 0.5 ? 'same' : 'differs by ' + d")"
for key in custom-style corner-radius outline-{width,position,color,opacity} shadow-opacity; do
  gset --schemadir $EXT/schemas reset $SCHEMA $key
done

# By default, GNOME 48 and 49 lay out monitors in screen pixels, and two of them make a style pixel at 200%. Windows
# must look as they do in the other layout.
for layout in logical physical; do
  physical=$([ $layout = physical ] && echo true || echo false)
  unit=$([ $layout = physical ] && echo 2 || echo 1)
  $physical && gset set org.gnome.mutter experimental-features "[]" 2>/dev/null
  ev "rwcTest.setScale(2, $physical); 0" >/dev/null
  need "2|$((960 * unit))" "$monitor_scale+'|'+global.stage.width" "the monitor is not at 200% in $layout pixels"
  if [ $layout = physical ]; then
    chk "at 200%, a window keeps its shape before it's resized" "2|$bounds" \
      "$(wait_for "2|$bounds" "const e = rwcTest.effect($wl); e.unit+'|'+e.rwcArgs[0]")"
    ev "rwcTest.bend($wl); 0" >/dev/null
    chk "at 200%, a bent window's lengths are its picture's" "1" "$(val "''+rwcTest.effect($wl).unit")"
    ev "$wl.remove_effect_by_name('still'); 0" >/dev/null
  fi
  ev "const w = ($wl).metaWindow; w.activate(global.get_current_time());
      w.move_resize_frame(true, ...[40, 40, 400, 300].map(v => v * $unit)); 0" >/dev/null
  wait_for "$((400 * unit))|ok" \
    "($wl).metaWindow.get_frame_rect().width+'|'+(rwcTest.boundsError($wl) || 'ok')" >/dev/null
  sleep 1
  ev "rwcTest.captureWindow($wl); 0" >/dev/null
  wait_for ok "rwcTest.shot === null ? 'pending' :
    rwcTest.keep('$layout', [0, 0, rwcTest.shot.get_width(), rwcTest.shot.get_height()])" >/dev/null
  bounds=$(val "''+rwcTest.effect($wl).rwcArgs[0]")
done
chk "at 200%, a window looks the same with monitors laid out in screen pixels" "same" \
  "$(val "const d = rwcTest.difference('physical', 'logical'); d < 0.5 ? 'same' : 'differs by ' + d")"
chk "X11: and there its corners are as large as an app's that scales itself" "2" \
  "$(wait_for 2 "''+rwcTest.effect($x11)._uniforms.get('texelScale')[0]")"
# Without a shadow, an X11 window's buffer keeps its size and place when only the scale changes.
eset sharp-windows true; eset custom-style true; eset shadow-opacity 0.0
ev "rwcTest.setScale(1, true); 0" >/dev/null
need "1|1920" "$monitor_scale+'|'+global.stage.width" "the monitor is not at 100% in screen pixels"
ev "($wl).metaWindow.minimize();
    const w = ($x11).metaWindow; w.move_resize_frame(true, 100, 100, 600, 400); w.raise(); 0" >/dev/null
sleep 1
# After a resize, the next repaint makes its buffer fit.
ev "$x11.queue_redraw(); 0" >/dev/null
sleep 0.5
ev "rwcTest.setScale(2, true); 0" >/dev/null
need 2 "''+rwcTest.effect($x11).unit" "the X11 window did not follow the scale"
sleep 1
# Both the frame and the capture are in screen pixels here. The last point is beside the window.
chk "X11: Keep Windows Sharp draws the whole window when the scale changes" "true|false" \
  "$(measure "const f=($x11).metaWindow.get_frame_rect(), pixel=rwcTest.pixels();
     const at = (x, y) => pixel(f.x + f.width * x, f.y + f.height * y).join();
     typeof pixel === 'string' ? pixel : (at(0.9, 0.9) === at(0.4, 0.4))+'|'+(at(1.2, 0.9) === at(0.4, 0.4))" \
    "global.stage.width / 2, global.stage.height / 2")"
ev "($wl).metaWindow.unminimize(); 0" >/dev/null
for key in sharp-windows custom-style shadow-opacity; do gset --schemadir $EXT/schemas reset $SCHEMA $key; done
gset set org.gnome.mutter experimental-features '["scale-monitor-framebuffer"]' 2>/dev/null
ev "rwcTest.setScale(1); 0" >/dev/null
need "1|1920" "$monitor_scale+'|'+global.stage.width" "the monitor did not change back to 100%"

# Clutter draws a window through a buffer at the next whole scale, which resamples it at fractional scales (#20), and
# samples that buffer unfiltered in the overview (#2); with Keep Windows Sharp it's drawn as without the extension.
WAYLAND_DISPLAY=rwc-ci GDK_BACKEND=wayland gjs /tests/integration/clients/pattern-gtk4.js >> $CLIENTS 2>&1 &
pattern='global.get_window_actors().find(a=>a.metaWindow.get_title()==="rwc-pattern")'
need true "$(rounded "$pattern")" "the pattern window did not open"
sharp_on="''+!!($pattern.get_effect('rounded-window-corners-sharp')?.enabled)"
# Buffer pixels per logical pixel of the pattern window, which follows the monitor's scale once the app redraws.
density="const t=($pattern).get_texture(); const [, w]=t.get_preferred_size(); ''+t.get_texture().get_width() / w"
# Keeps an area of the pattern window, insideOf or previewOf, without the extension and with each effect.
keep_pattern() {
  disable_ext
  measure "rwcTest.keep('$1-plain', rwcTest.$2($pattern))" "${3:-}" >/dev/null
  ev "Main.extensionManager.enableExtension('$UUID'); 0" >/dev/null
  wait_for true "$(rounded "$pattern")" >/dev/null
  for sharp in false true; do
    eset sharp-windows $sharp
    wait_for $sharp "$sharp_on" >/dev/null
    sleep 1
    measure "rwcTest.keep('$1-$sharp', rwcTest.$2($pattern))" "${3:-}" >/dev/null
  done
  eset sharp-windows false
}
ev "rwcTest.setScale(1.25); 0" >/dev/null
wait_for 1.25 "$monitor_scale" >/dev/null
ev "const w = ($pattern).metaWindow; w.move_resize_frame(true, 40, 40, 400, 300);
    w.activate(global.get_current_time()); 0" >/dev/null
need 40,40 "const f=($pattern).metaWindow.get_frame_rect(); f.x+','+f.y" "the pattern window did not move"
need 1.25 "$density" "the pattern window did not redraw at 125%"
# Spoil how much of the app's border is hidden, then let a picture of a new size come, as at the end of a resize: once
# the window keeps its size, the border removal must follow the picture.
need 1 "''+rwcTest.effect($pattern)._borderWidth" "the pattern window's border is not hidden"
ev "const a = $pattern; const e = rwcTest.effect(a);
    e._appBlur = 0; e._setBorderRemoval(); e._pictureWidth = 0; a.emit('damaged'); 0" >/dev/null
chk "a resize's last picture sets how much of the app's border is hidden" "ok" \
  "$(wait_for ok "rwcTest.effect($pattern)._resizeTimeoutId ? 'resizing' : rwcTest.inputsError($pattern) || 'ok'")"
keep_pattern desktop insideOf
# Each frame of an animation is new to Keep Windows Sharp, as is the first of a clone at a new size.
keep_moving() {
  ev "globalThis.rwcClone = new imports.gi.Clutter.Clone({source: $pattern, x: 40, y: 400, scale_x: 0.6, scale_y: 0.6});
      Main.layoutManager.uiGroup.add_child(rwcClone);
      rwcTest.capture(global.stage.width, global.stage.height); 0" >/dev/null
  wait_for ok "rwcTest.shot === null ? 'pending' : rwcTest.keep('$1', rwcTest.previewOf($pattern))" >/dev/null
  ev "rwcClone.destroy(); 0" >/dev/null
}
disable_ext
keep_moving moving-plain
ev "Main.extensionManager.enableExtension('$UUID'); 0" >/dev/null
wait_for true "$(rounded "$pattern")" >/dev/null
eset sharp-windows true
wait_for true "$sharp_on" >/dev/null
sleep 1
keep_moving moving-true
chk "at 125%, Keep Windows Sharp sizes its moving buffer to the monitor scale" "true" \
  "$(val "const s = rwcTest.tracker()._windows.get($pattern)._sharp; ''+(s._moving.size[0] <= s._buffers[0].size[0])")"
eset sharp-windows false
chk "at 125%, Keep Windows Sharp draws a moving window as without the extension" "same" \
  "$(val "const d = rwcTest.difference('moving-true', 'moving-plain'); d < 0.5 ? 'same' : 'differs by ' + d")"
ev "rwcTest.setScale(1); 0" >/dev/null
wait_for 1 "$monitor_scale" >/dev/null
ev "const w = ($pattern).metaWindow; w.move_resize_frame(true, 40, 40, 1360, 820);
    w.activate(global.get_current_time()); 0" >/dev/null
need 1 "$density" "the pattern window did not redraw at 100%"
overview show true
keep_pattern overview previewOf "global.stage.width, global.stage.height"
overview hide false
# Out of 255, so Clutter's own differ clearly and the sharp effect's not at all.
for scene in desktop overview; do
  where=$([ $scene = desktop ] && echo 'at 125%' || echo 'in the overview')
  chk "$where, Clutter's buffer changes how a window looks" "changed" \
    "$(val "const d = rwcTest.difference('$scene-false', '$scene-plain'); d > 1 ? 'changed' : 'differs by ' + d")"
  chk "$where, Keep Windows Sharp draws a window as without the extension" "same" \
    "$(val "const d = rwcTest.difference('$scene-true', '$scene-plain'); d < 0.5 ? 'same' : 'differs by ' + d")"
done
# Shows the pattern window at more sizes, as a dock's previews do: clones at the given scales.
clone_pattern() {
  ev "globalThis.rwcClones = [$1].map((s, i) => {
        const c = new imports.gi.Clutter.Clone({source: $pattern, x: 40 + i * 300, y: 900, scale_x: s, scale_y: s});
        Main.layoutManager.uiGroup.add_child(c);
        return c;
      }); 0" >/dev/null
}
# Shown at more sizes than Keep Windows Sharp keeps buffers for, a window still goes idle.
eset sharp-windows true
wait_for true "$sharp_on" >/dev/null
clone_pattern 0.5,0.4,0.3,0.2,0.1
sleep 2
# The clones that show the window's gray, not the blue desktop.
drawn=$(measure "rwcTest.shot === null ? 'pending' : ''+rwcClones.filter(({x, y}) =>
    rwcTest.keep('clone', [x + 10, y + 30, x + 50, y + 60]) === 'ok' &&
    rwcTest.kept.clone.every((v, i, all) => i % 3 || Math.abs(v - all[i + 2]) < 32)).length" \
  "global.stage.width, global.stage.height")
ev "globalThis.rwcFrames = 0; globalThis.rwcHook = global.stage.connect('after-paint', () => rwcFrames++); 0" >/dev/null
sleep 2
chk "Keep Windows Sharp: a window shown at six sizes goes idle" "idle" \
  "$(val "global.stage.disconnect(rwcHook); rwcClones.forEach(c => c.destroy());
     rwcFrames < 10 ? 'idle' : rwcFrames + ' frames in 2 s'")"
chk "Keep Windows Sharp: and is drawn at each of them" "5" "$drawn"
# With no other buffer left, its smallest size on screen and one off screen share the buffer for moving windows (#59).
clone_pattern 0.5,0.4,0.3,0.25
ev "const {Clutter} = imports.gi;
    globalThis.rwcTimeline = new Clutter.Timeline({duration: 1000, repeat_count: -1, actor: global.stage});
    rwcTimeline.connect('new-frame', () => $pattern.queue_redraw());
    rwcTimeline.start(); 0" >/dev/null
sleep 1
ev "const {Clutter} = imports.gi;
    const box = new Clutter.Actor({x: 1300, y: 900, offscreen_redirect: Clutter.OffscreenRedirect.ALWAYS});
    box.add_child(new Clutter.Clone({source: $pattern, scale_x: 0.05, scale_y: 0.05}));
    Main.layoutManager.uiGroup.add_child(box);
    rwcClones.push(box); 0" >/dev/null
sleep 1
# Near the bottom right of the smallest on screen, whose stripes are gray and the desktop blue.
shown=$(measure "const {x, y, width, height} = rwcClones[3], pixel = rwcTest.pixels();
    const whole = ([r, , b]) => Math.abs(r - b) < 32;
    typeof pixel === 'string' ? pixel : ''+whole(pixel(Math.round(x + width * 0.2), Math.round(y + height * 0.2)))" \
  "global.stage.width, global.stage.height")
ev "rwcTimeline.stop(); rwcClones.forEach(c => c.destroy()); 0" >/dev/null
chk "Keep Windows Sharp: a window also painted off screen is whole on screen" "true" "$shown"
# Shown at three sizes and left idle, it keeps a buffer for each, and draws the next repaint from them. Frames
# aren't counted, as the top bar's clock and the apps draw their own. A frame that stalls for 100 ms while the window
# wakes drops buffers too, so it gets three tries.
sharp_effect="rwcTest.tracker()._windows.get($pattern)._sharp"
for _ in 1 2 3; do
  clone_pattern 0.5,0.3
  sleep 3
  ev "globalThis.rwcKept = new Set($sharp_effect._buffers);
      globalThis.rwcSince = imports.gi.GLib.get_monotonic_time();
      global.stage.queue_redraw(); 0" >/dev/null
  sleep 1
  buffers=$(val "const buffers = $sharp_effect._buffers; rwcClones.forEach(c => c.destroy());
    const kept = buffers.filter(b => rwcKept.has(b)).length;
    kept + ' kept, ' + buffers.filter(b => b.drawn > rwcSince).length + ' drawn'")
  [ "$buffers" = "3 kept, 3 drawn" ] && break
done
chk "Keep Windows Sharp: a window left idle at three sizes keeps a buffer for each" "3 kept, 3 drawn" "$buffers"
# Moving at one scale, as a window can for part of an animation, it gets a buffer for that scale only once it stops.
ev "const sharp = $sharp_effect;
    globalThis.rwcKept = new Set(sharp._buffers);
    globalThis.rwcClone = new imports.gi.Clutter.Clone({source: $pattern, x: 40, y: 500, scale_x: 0.6, scale_y: 0.6});
    Main.layoutManager.uiGroup.add_child(rwcClone);
    const timeline = new imports.gi.Clutter.Timeline({duration: 1000, actor: global.stage});
    timeline.connect('new-frame', (t, ms) => { rwcClone.x = 40 + ms / 3.7; });
    timeline.connect('completed', () => { rwcMade = sharp._buffers.filter(b => !rwcKept.has(b)).length; });
    globalThis.rwcMade = null;
    globalThis.rwcTimeline = timeline;
    timeline.start(); 0" >/dev/null
chk "Keep Windows Sharp: a window moving at one scale gets a buffer for it once it stops" "0 moving, 1 stopped" \
  "$(wait_for '0 moving, 1 stopped' "rwcMade === null ? 'moving' :
     rwcMade + ' moving, ' + $sharp_effect._buffers.filter(b => !rwcKept.has(b)).length + ' stopped'")"
ev "rwcClone.destroy(); 0" >/dev/null
# HDR shows what's brighter than SDR white, which 8-bit buffers would clip (#35). The pattern window's surface is
# told it's PQ, as an HDR video's is; HDR comes on after the window is rounded, so its buffers are made again.
surface="($pattern).get_children()[0].get_children()[0]"
ev "globalThis.rwcColorState = $surface.get_color_state(); 0" >/dev/null
hdr() {
  ev "global.context.get_debug_control().force_hdr = $1; 0" >/dev/null
  need $1 "''+global.stage.peek_stage_views().every(v =>
    v.color_state.required_format() === imports.gi.Clutter.EncodingRequiredFormat.FP16)" \
    "HDR did not switch to $1"
  # Reconfiguring monitors on force_hdr reverts a temporary scale on GNOME 48-49.
  if [ "$(val "$monitor_scale")" != 1 ]; then
    ev "rwcTest.setScale(1); 0" >/dev/null
    wait_for 1 "$monitor_scale" >/dev/null
  fi
  $1 || return 0
  # The app's next picture shows as PQ.
  ev "const {Clutter} = imports.gi;
      $surface.set_color_state(Clutter.ColorStateParams.new(global.stage.context,
        Clutter.Colorspace.BT2020, Clutter.TransferFunction.PQ));
      ($pattern).metaWindow.move_resize_frame(true, 100, 100, 600 + $2, 400);
      ($pattern).metaWindow.raise(); 0" >/dev/null
  need $((600 + $2)) "''+($pattern).metaWindow.get_frame_rect().width" "the pattern window did not resize"
  sleep 1
}
# The middle of the pattern window, where 1 is SDR white; three pixels across hold a white stripe.
bright() {
  local got=
  ev "const [x1, y1, x2, y2] = rwcTest.insideOf($pattern);
      rwcTest.brightness(Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2)); 0" >/dev/null
  for _ in $(seq 50); do
    got=$(val "''+rwcTest.bright")
    [ "$got" != null ] && break
    sleep 0.2
  done
  printf '%s' "$got"
}
hdr true 0
disable_ext
plain=$(bright)
# Mutter 48 blends HDR in linear (1.0 = peak, 0.02 = SDR white); 49+ puts SDR white at 1.0 (peak > 5).
min_hdr=$(val "const v = global.stage.peek_stage_views()[0];
  ''+(v.color_state.equals(v.color_state.get_blending(true)) ? 0.5 : 1.5)")
[ "$(val "''+($plain > $min_hdr)")" = true ] || { echo "FATAL: the window shows no HDR (brightness $plain)"; exit 1; }
ev "Main.extensionManager.enableExtension('$UUID'); 0" >/dev/null
wait_for true "$(rounded "$pattern")" >/dev/null
same_as_plain() { val "Math.abs($1 - $plain) < 0.1 ? 'same' : '$1 for $plain'"; }
for sharp in false true; do
  hdr false
  eset sharp-windows $sharp
  wait_for $sharp "$sharp_on" >/dev/null
  sleep 1
  hdr true $([ $sharp = true ] && echo 2 || echo 4)
  name=$([ $sharp = true ] && echo 'Keep Windows Sharp draws a window' || echo 'a rounded window is')
  chk "with HDR switched on after rounding, $name as bright as without the extension" "same" \
    "$(same_as_plain "$(bright)")"
  if [ $sharp = false ]; then
    # An HDR window's buffers are made in JavaScript, so a resize must not take a new one at every size.
    ev "const win = ($pattern).metaWindow, effect = rwcTest.effect($pattern);
        const {x, y, width, height} = win.get_frame_rect();
        const sizes = new Set();
        const timeline = new imports.gi.Clutter.Timeline({duration: 2000, actor: global.stage});
        let frame = 0;
        timeline.connect('new-frame', () => {
            sizes.add(effect.get_target_size().join());
            win.move_resize_frame(true, x, y, width + 2 * ++frame, height + frame);
        });
        timeline.connect('completed', () => { rwcSizes = sizes.size; });
        globalThis.rwcSizes = null;
        globalThis.rwcTimeline = timeline;
        timeline.start(); 0" >/dev/null
    chk "with HDR on, a resize takes few new buffers" "few" \
      "$(wait_for few "rwcSizes === null ? 'resizing' : rwcSizes > 1 && rwcSizes < 8 ? 'few' : rwcSizes + ' sizes'")"
  fi
  # An effect that bends the window draws it in the window's own color state, which ours must not change.
  ev "const w = ($x11).metaWindow; w.move_resize_frame(true, 40, 40, 400, 300); w.raise(); 0" >/dev/null
  need 40,40 "const f=($x11).metaWindow.get_frame_rect(); f.x+','+f.y" "the X11 window did not move"
  sleep 0.5
  measure "rwcTest.keep('rest-$sharp', rwcTest.insideOf($x11))" >/dev/null
  ev "rwcTest.bend($x11); 0" >/dev/null
  sleep 0.5
  measure "rwcTest.keep('bent-$sharp', rwcTest.insideOf($x11))" >/dev/null
  [ $sharp = true ] || chk "with HDR on, a bent window's buffer has its exact size" "true" \
    "$(val "const v=rwcTest.effect($x11).get_actor().get_paint_volume();
       ''+[v.get_width(), v.get_height()].every(size => size % 128 > 0)")"
  ev "$x11.remove_effect_by_name('still'); 0" >/dev/null
  chk "with HDR on, $name in the same colors while it's bent" "same" \
    "$(val "const d = rwcTest.difference('bent-$sharp', 'rest-$sharp'); d < 0.5 ? 'same' : 'differs by ' + d")"
  wait_for true "$(rounded "$x11")" >/dev/null
done
hdr false
ev "$surface.set_color_state(rwcColorState); 0" >/dev/null
# Alt+Print paints a window on its own and saves it at once, which must find it drawn (#36).
for sharp in false true; do
  eset sharp-windows $sharp
  wait_for $sharp "$sharp_on" >/dev/null
  sleep 1
  ev "rwcTest.captureWindow($pattern); 0" >/dev/null
  wait_for ok "rwcTest.shot === null ? 'pending' :
    rwcTest.keep('window-$sharp', [0, 0, rwcTest.shot.get_width(), rwcTest.shot.get_height()])" >/dev/null
done
chk "Keep Windows Sharp: a window saved on its own is as the effect draws it" "same" \
  "$(val "const d = rwcTest.difference('window-true', 'window-false'); d < 1 ? 'same' : 'differs by ' + d")"
# Maximizing switches the effect off and on; it must not make a new snippet each time, as Cogl builds a program for it.
ev "const {Snippet} = imports.gi.Cogl;
    const make = Snippet.new;
    globalThis.rwcSnippets = 0;
    Snippet.new = (...args) => { rwcSnippets++; return make(...args); }; 0" >/dev/null
for _ in $(seq 10); do
  ev "rwcTest.maximize(($pattern).metaWindow); 0" >/dev/null
  wait_for false "$sharp_on" >/dev/null
  ev "rwcTest.unmaximize(($pattern).metaWindow); 0" >/dev/null
  wait_for true "$sharp_on" >/dev/null
  sleep 0.1
done
chk "Keep Windows Sharp: switching it off and on builds no new shaders" "0" "$(val "''+rwcSnippets")"
# GJS keeps each buffer a paint replaces until it collects, so a resize must not replace the window's buffer at
# every size: only at its first, as any single size change does, and when the window outgrows it.
ev "const win = ($pattern).metaWindow;
    const {x, y, width, height} = win.get_frame_rect();
    const sharp = $sharp_effect;
    const seen = new Set();
    globalThis.rwcHook = global.stage.connect('after-paint', () => seen.add(sharp._buffers[0].framebuffer));
    const timeline = new imports.gi.Clutter.Timeline({duration: 2000, actor: global.stage});
    let frame = 0;
    timeline.connect('new-frame', () => win.move_resize_frame(true, x, y, width - 4 * (++frame % 30), height));
    timeline.connect('completed', () => {
        global.stage.disconnect(rwcHook);
        rwcBuffers = seen.size;
    });
    globalThis.rwcBuffers = null;
    globalThis.rwcTimeline = timeline;
    timeline.start(); 0" >/dev/null
chk "Keep Windows Sharp: a resize replaces the window's buffer at most twice" "kept" \
  "$(wait_for kept "rwcBuffers === null ? 'resizing' : rwcBuffers <= 3 ? 'kept' : rwcBuffers + ' buffers'")"
# On the desktop, in the overview, its workspace thumbnail and the app grid, a window keeps a buffer for each.
apps_page() { ev "Main.overview.dash.showAppsButton.checked = $1; 0" >/dev/null; sleep 0.5; }
cycle_overview() { overview show true; sleep 0.5; apps_page true; apps_page false; overview hide false; sleep 0.5; }
cycle_overview
ev "globalThis.rwcKept = new Set($sharp_effect._buffers); 0" >/dev/null
cycle_overview; cycle_overview
chk "Keep Windows Sharp: overview after overview, through the app grid, a window keeps its buffers" "kept" \
  "$(val "const fresh = $sharp_effect._buffers.filter(b => !rwcKept.has(b)).length;
     fresh ? fresh + ' new buffers' : 'kept'")"
# An effect that bends the window moves ours to its picture and back.
ev "globalThis.rwcKept = $sharp_effect._buffers[0]; rwcTest.bend($pattern); 0" >/dev/null
bent=$(wait_for still "$pattern.get_effects().map(e=>e.get_name()).join()")
sleep 0.5
ev "$pattern.remove_effect_by_name('still'); 0" >/dev/null
wait_for true "$sharp_on" >/dev/null
sleep 0.5
chk "Keep Windows Sharp: a window keeps its buffers when it's bent" "still|true" \
  "$bent|$(val "''+$sharp_effect._buffers.includes(rwcKept)")"
chk "Keep Windows Sharp: other extensions still find an offscreen effect" "true" \
  "$(val "''+($sharp_effect instanceof imports.gi.Clutter.OffscreenEffect)")"
# As for a window too large for the GPU's textures.
measure "rwcTest.keep('fits', rwcTest.insideOf($pattern))" "global.stage.width, global.stage.height" >/dev/null
ev "const s = $sharp_effect;
    s._place = () => { throw new imports.gi.Gio.IOErrorEnum({code: 0, message: 'too large'}); };
    s._release();
    s.queue_repaint(); 0" >/dev/null
sleep 0.5
measure "rwcTest.keep('too-large', rwcTest.insideOf($pattern))" "global.stage.width, global.stage.height" >/dev/null
chk "Keep Windows Sharp: a window without room for its buffer is still drawn" "0|same" \
  "$(val "const s = $sharp_effect, d = rwcTest.difference('too-large', 'fits');
     const r = s._buffers.length + '|' + (d < 0.5 ? 'same' : 'differs by ' + d);
     delete s._place; s.queue_repaint(); r")"
sleep 0.5
# Updating a uniform on the disabled plain effect must not mark Keep Windows Sharp dirty.
ev "const a=$pattern, e=rwcTest.effect(a), s=$sharp_effect;
    const origFill=s._fill.bind(s), oldSmear=e._uniforms.get('smear')[0];
    globalThis.rwcDirtied='pending';
    let dirtied=false;
    s._fill=(node, buf, ...rest)=>{if(buf.stale)dirtied=true; return origFill(node, buf, ...rest);};
    const id=global.stage.connect('after-paint', ()=>{
      global.stage.disconnect(id); s._fill=origFill; e._setUniform('smear', [oldSmear]); rwcDirtied=''+dirtied;
    });
    e._setUniform('smear', [oldSmear ? 0 : 1]); global.stage.queue_redraw(); 0" >/dev/null
chk "Keep Windows Sharp: a disabled plain effect uniform update does not dirty it" "false" \
  "$(wait_for false "rwcDirtied")"
# It must repaint when anything it draws with changes, even the width of the border it hides, and only then.
ev "const w = rwcTest.tracker()._windows.get($pattern);
    globalThis.rwcRepaints = 0;
    w._sharp.queue_repaint = () => { rwcRepaints++; };
    w.sync(); w.sync(); 0" >/dev/null
unchanged=$(val "''+rwcRepaints")
eset border-width 3
wait_for 3 "''+rwcTest.effect($pattern)._borderWidth" >/dev/null
chk "Keep Windows Sharp: only a change repaints it, and a wider border does" "0|true" \
  "$unchanged|$(val "''+(rwcRepaints > 0)")"
ev "delete $sharp_effect.queue_repaint; 0" >/dev/null
eset border-width 1
wait_for 1 "''+rwcTest.effect($pattern)._borderWidth" >/dev/null
# Continuous repainting after leaving the overview still drops unused buffers once KEEP_USEC has passed.
cycle_overview
ev "const a = $pattern, s = $sharp_effect;
    globalThis.rwcPruned = 'pending';
    const several = s._buffers.length > 1;
    const timeline = new imports.gi.Clutter.Timeline({duration: 2500, actor: global.stage});
    timeline.connect('new-frame', () => a.queue_redraw());
    timeline.connect('completed', () => { rwcPruned = \`\${several}|\${s._buffers.length}|\${s._moving !== null}\`; });
    globalThis.rwcTimeline = timeline;
    timeline.start(); 0" >/dev/null
chk "Keep Windows Sharp: continuous repainting drops unused buffers" "true|1|false" \
  "$(wait_for 'true|1|false' "rwcPruned")"
eset sharp-windows false
chk "Keep Windows Sharp: switching it off removes its effect" "false" \
  "$(wait_for false "''+!!($pattern.get_effect('rounded-window-corners-sharp'))")"
ev "($pattern).metaWindow.delete(global.get_current_time()); 0" >/dev/null
need false "''+!!($pattern)" "the pattern window did not close"

# Windows that leave no room of their own still get the whole shadow (#14), and on X11 only ours.
RWC_BARE=1 WAYLAND_DISPLAY=rwc-ci GDK_BACKEND=wayland gjs $CLIENT >> $CLIENTS 2>&1 &
RWC_BARE=1 DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH GDK_BACKEND=x11 gjs $CLIENT >> $CLIENTS 2>&1 &
bare='global.get_window_actors().filter(a=>a.metaWindow.get_title()==="rwc-bare")'
bare_wl="$bare.find(a=>!rwcTest.isX11(a))"
bare_x11="$bare.find(a=>rwcTest.isX11(a))"
need '2|0' "const ws=$bare.map(a=>a.metaWindow);
     ws.length+'|'+Math.max(...ws.map(w=>{const f=w.get_frame_rect(),b=w.get_buffer_rect();
     return Math.max(f.x-b.x,f.y-b.y,b.x+b.width-f.x-f.width,b.y+b.height-f.y-f.height);}))" \
  "the bare windows did not open, or left room of their own"
chk "every rounded window has room for the whole shadow" "ok" \
  "$(wait_for ok "const ws=[...$bare,$wl,$x11]; ws.every(rwcTest.rounded) ?
     ws.map(a=>rwcTest.room(a)).filter(r=>r<27).join() || 'ok' : 'not rounded yet'")"
# Show a window alone in the same place and print how much its shadow darkens the background.
shadow_of() {
  ev "const b=$1; for (const a of global.get_window_actors()) if (a !== b) a.metaWindow.minimize();
      b.metaWindow.unminimize(); b.metaWindow.move_resize_frame(true, 100, 60, 300, 250);
      b.metaWindow.activate(global.get_current_time()); 0" >/dev/null
  wait_for 100,60 "const f=($1).metaWindow.get_frame_rect(); f.x+','+f.y" >/dev/null
  sleep 1
  measure "rwcTest.shadowShowing($1)"
}
shadow_wl=$(shadow_of "$bare_wl")
shadow_x11=$(shadow_of "$bare_x11")
if [ "$shadow_wl" = unsupported ]; then
  echo "  SKIP  the shadow is drawn beside a bare window, once (needs --privileged)"
else
  chk "the shadow is drawn beside a bare window" "ok" \
    "$(val "Number('$shadow_wl'.split(',')[2]) > 0.05 ? 'ok' : 'darkens 3 px out by $shadow_wl'")"
  chk "X11: mutter's own shadow does not add to it" "ok" \
    "$(val "const w='$shadow_wl'.split(',').map(Number), x='$shadow_x11'.split(',').map(Number);
       w.every((v, i) => Math.abs(v - x[i]) < 0.02) ? 'ok' : 'Wayland $shadow_wl, X11 $shadow_x11'")"
  # Mutter fades the picture of an X11 window that asks for an opacity, and libadwaita's shadow is in its picture.
  opacity() { DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH python3 -c '
import ctypes, sys
x = ctypes.CDLL("libX11.so.6")
x.XOpenDisplay.restype = ctypes.c_void_p
x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
x.XChangeProperty.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_int,
                              ctypes.c_int, ctypes.POINTER(ctypes.c_ulong), ctypes.c_int]
x.XDeleteProperty.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong]
x.XCloseDisplay.argtypes = [ctypes.c_void_p]
d = x.XOpenDisplay(None)
win, atom = int(sys.argv[1], 16), x.XInternAtom(d, b"_NET_WM_WINDOW_OPACITY", 0)
if sys.argv[2] == "none":
    x.XDeleteProperty(d, win, atom)
else:
    x.XChangeProperty(d, win, atom, 6, 32, 0, ctypes.byref(ctypes.c_ulong(int(sys.argv[2], 16))), 1)
x.XCloseDisplay(d)' "$(val "($bare_x11).metaWindow.get_description().split(' ')[0]")" "$1"; }
  opacity 0x7fffffff
  wait_for 127 "''+$bare_x11.get_children()
    .find(c => c.constructor.\$gtype.name.startsWith('MetaSurface')).opacity" >/dev/null
  shadow_half=$(shadow_of "$bare_x11")
  chk "X11: the shadow fades with the opacity the window asks for" "ok" \
    "$(val "const x='$shadow_x11'.split(',').map(Number), h='$shadow_half'.split(',').map(Number);
       Math.abs(h[2] / x[2] - 0.5) < 0.05 ? 'ok' : 'opaque $shadow_x11, at half $shadow_half'")"
  opacity none
  # An app that draws its own corners and shadow in a clear margin, without saying where its frame is, is left as it
  # draws itself.
  SELF_DRAWN=/tests/integration/clients/self-drawn-gtk3.js
  WAYLAND_DISPLAY=rwc-ci GDK_BACKEND=wayland gjs $SELF_DRAWN >> $CLIENTS 2>&1 &
  DISPLAY=$XDISPLAY XAUTHORITY=$XAUTH GDK_BACKEND=x11 gjs $SELF_DRAWN >> $CLIENTS 2>&1 &
  drawn='global.get_window_actors().filter(a=>a.metaWindow.get_title()==="rwc-self-drawn")'
  need '2|true' "const ws=$drawn; ws.length+'|'+ws.every(a=>{const w=a.metaWindow;
     return rwcTest.rounded(a) && w.get_frame_rect().equal(w.get_buffer_rect());})" \
    "the self-drawn windows did not open, declared their frame, or were not tracked"
  for kind in Wayland X11; do
    a="$drawn.find(a=>!rwcTest.isX11(a))"; [ $kind = X11 ] && a="$drawn.find(a=>rwcTest.isX11(a))"
    shown=$(shadow_of "$a")
    chk "$kind: no outline or shadow around a window that draws its own" "ok" \
      "$(val "'$shown'.split(',').every(v => Math.abs(v) < 0.01) ? 'ok' : 'darkens 1 to 12 px out by $shown'")"
  done
  ev "$drawn.forEach(a=>a.metaWindow.delete(global.get_current_time())); 0" >/dev/null
  need 0 "''+$drawn.length" "the self-drawn windows did not close"
fi
# A window that already fills a monitor without the top bar changes state without changing size (#24); its look must
# follow anyway.
struts() { ev "const l = Main.layoutManager; l._trackedActors.find(a => a.actor === l.panelBox).affectsStruts = $1;
    l._queueUpdateRegions(); 0" >/dev/null; }
struts false
# The Shell updates the work area later, and a window moved before then is kept below the top bar.
need true "const a=global.workspace_manager.get_active_workspace().get_work_area_all_monitors(); ''+(a.y===0)" \
  "the top bar kept its room"
for kind in Wayland X11; do
  a=$bare_wl; [ $kind = X11 ] && a=$bare_x11
  ev "const w=($a).metaWindow, m=global.display.get_monitor_geometry(w.get_monitor()); w.unminimize();
    w.move_resize_frame(false, m.x, m.y, m.width, m.height); 0" >/dev/null
  need "true|true" "const w=($a).metaWindow, f=w.get_frame_rect(),
      m=global.display.get_monitor_geometry(w.get_monitor());
    (f.width===m.width && f.height===m.height)+'|'+rwcTest.rounded($a)" \
    "the $kind bare window did not fill the monitor"
  ev "($a).metaWindow.make_fullscreen(); 0" >/dev/null
  chk "$kind: a window that fills the monitor loses its rounding when it goes fullscreen" "false" \
    "$(wait_for false "$(rounded "$a")")"
  ev "($a).metaWindow.unmake_fullscreen(); 0" >/dev/null
  chk "$kind: and gets it back when it leaves fullscreen" "true" "$(wait_for true "$(rounded "$a")")"
done
struts true
ev "$bare.forEach(a=>a.metaWindow.delete(global.get_current_time()));
    global.get_window_actors().forEach(a=>a.metaWindow.unminimize()); 0" >/dev/null
need 3 "$windows" "the bare windows did not close"

# A window whose main buffer is 1x1, stretched by a viewport, must still show what it draws (#27).
if command -v gst-launch-1.0 >/dev/null; then
  WAYLAND_DISPLAY=rwc-ci gst-launch-1.0 videotestsrc pattern=red ! waylandsink >> $CLIENTS 2>&1 &
  video='global.get_window_actors().find(a=>/gst/i.test(a.metaWindow.get_wm_class()||""))'
  need true "''+!!($video)" "the video window did not open"
  ev "const w=($video).metaWindow; w.move_resize_frame(true, 60, 60, 320, 240);
    w.activate(global.get_current_time()); 0" >/dev/null
  wait_for 60,60 "const f=($video).metaWindow.get_frame_rect(); f.x+','+f.y" >/dev/null
  sleep 1
  shown=$(measure "rwcTest.colorAt($video)")
  if [ "$shown" = unsupported ]; then
    echo "  SKIP  a viewport-stretched window shows its video (needs --privileged)"
  else
    chk "a viewport-stretched window is rounded and shows its video" "true|red" \
      "$(val "$(rounded "$video")+'|'+
        ('$shown'.split(',').map(Number).every((v, i) => i === 0 ? v > 200 : v < 60) ? 'red' : '$shown')")"
  fi
  ev "($video).metaWindow.delete(global.get_current_time()); 0" >/dev/null
  need 3 "$windows" "the video window did not close"
else
  echo "  SKIP  a viewport-stretched window shows its video (needs GStreamer's waylandsink)"
fi

# Stress: churn windows, states, the style and the extension itself, then audit every window.
open_wl; open_wl; open_x11
need 6 "$windows" "the stress windows did not open"
for _ in $(seq 10); do
  ev 'for (const a of global.get_window_actors()) {
      rwcTest.maximize(a.metaWindow); rwcTest.unmaximize(a.metaWindow);
    } 0' >/dev/null
done
for i in $(seq 10); do
  ev "for (const a of global.get_window_actors().filter(rwcTest.isX11))
      a.metaWindow.move_resize_frame(true, 100, 100, $((500 + i * 30)), $((400 + i * 20))); 0" >/dev/null
done
ev 'for (const a of global.get_window_actors().filter(a => !rwcTest.isAdwaita(a)).slice(0, 2))
    a.metaWindow.delete(global.get_current_time()); 0' >/dev/null
need 4 "$windows" "the stress windows did not close"
open_wl; open_x11
need 6 "$windows" "the stress windows did not reopen"
for _ in $(seq 3); do
  ev 'Main.overview.show(); Main.overview.hide(); 0' >/dev/null
  printf 'window.csd { border-radius: 0px; }\n' > $ROOT/config/gtk-4.0/gtk.css; sleep 0.3
  rm -f $ROOT/config/gtk-4.0/gtk.css; sleep 0.3
done
# Enabling and disabling complete asynchronously, so wait for each one.
state="''+Main.extensionManager.lookup('$UUID').state"
for _ in $(seq 5); do
  disable_ext
  ev "Main.extensionManager.enableExtension('$UUID'); 0" >/dev/null
  wait_for 1 "$state" >/dev/null
done
chk "after the stress, every window is in the right state" "ok" "$(wait_for ok 'rwcTest.audit()')"

disable_ext
chk "disable leaves no effects behind" "0" \
  "$(wait_for 0 'let n=0; const walk=a=>{if(a.get_effects)n+=rwcTest.ours(a);a.get_children().forEach(walk);};
     global.get_window_actors().forEach(walk); ""+n')"
ev "Main.extensionManager.enableExtension('$UUID'); 0" >/dev/null
chk "enabling again restores every effect" "ok" "$(wait_for ok 'rwcTest.audit()')"

# The preferences find every file they import, or they open as an error page.
prefs='global.get_window_actors().find(a=>a.metaWindow.get_wm_class()==="org.gnome.Shell.Extensions")'
# The preferences must show these without writing them back: colors spelled unlike GTK, and a custom style switch
# never used.
eset outline-color "'#ffffff'"; eset shadow-color "'red'"
DBUS_SESSION_BUS_ADDRESS=$BUS gdbus call --session -d org.freedesktop.DBus -o /org/freedesktop/DBus \
  -m org.freedesktop.DBus.UpdateActivationEnvironment '{"WAYLAND_DISPLAY": "rwc-ci"}' >/dev/null
DBUS_SESSION_BUS_ADDRESS=$BUS gnome-extensions prefs $UUID >/dev/null 2>&1
name=$(val "Main.extensionManager.lookup('$UUID').metadata.name")
chk "the preferences open" "$name" "$(wait_for "$name" "($prefs)?.metaWindow.get_title() ?? 'no window'")"
sleep 1
custom_style=$(val "rwcTest.tracker()._settings.get_user_value('custom-style') ?? 'unset'")
chk "opening the preferences leaves the stored values alone" "'#ffffff'|'red'|unset" \
  "$(eget outline-color)|$(eget shadow-color)|$custom_style"
gset --schemadir $EXT/schemas reset-recursively $SCHEMA
ev "$prefs.metaWindow.delete(global.get_current_time()); 0" >/dev/null
need false "''+!!($prefs)" "the preferences did not close"
used=$(WAYLAND_DISPLAY=rwc-ci DBUS_SESSION_BUS_ADDRESS=$BUS \
  GI_TYPELIB_PATH=/usr/lib64/gnome-shell/girepository-1.0 timeout 60 gjs -m "$HERE/clients/prefs-lifecycle.js" "$EXT" \
  /usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource 2>/dev/null)
chk "the preferences change and remove a style, and disconnect every settings handler when closed" \
  'true, 0 popped; {"border-method":"off","custom-style":true,"corner-radius":20}, chromium removed, 0 closed' \
  "$(sed -n 1p <<< "$used")"
chk "removing an entry moves the focus to the next one, and doesn't scroll" "app16, in place" \
  "$(sed -n 2p <<< "$used")"
chk "Pick Window is greyed out until a window is picked" "greyed out, then ready" "$(sed -n 3p <<< "$used")"

chk "Escape closes the app chooser" "closed" "$(sed -n 4p <<< "$used")"
chk "showing a style that inherits everything leaves it alone" '{"gtk3":{}}' "$(sed -n 5p <<< "$used")"

chk "what the effect read from its window matched the window whenever it was drawn" "ok" \
  "$(val "global.stage.disconnect(rwcInputsHook); rwcInputs || 'ok'")"

# At logout the shell closes its windows after GJS is gone. dbus-run-session passes the shell's exit code on.
open=$(wait_for true "$(rounded "$wl")")
kill $SPID
for _ in $(seq 75); do kill -0 $SPID 2>/dev/null || break; sleep 0.2; done
kill -9 $SPID 2>/dev/null
wait $SHELL_JOB
chk "logging out with a rounded window open doesn't crash the shell" "true|0" "$open|$?"

chk "no errors or warnings logged by the extension" "0" \
  "$(grep -cE "rounded-window-corners:|JS ERROR|JS WARNING: [^ ]*$UUID|Unhandled promise rejection" \
    $ROOT/log/shell.log)"

echo; echo "  RESULT: $PASS passed, $FAIL failed"
exit $FAIL
