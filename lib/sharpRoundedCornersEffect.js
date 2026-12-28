/**
 * Rounded corners drawn through a buffer at the density the window is shown at
 *
 * Works around mutter#2214 and gnome-shell#7903; remove once mutter draws offscreen effects without resampling them.
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';

import {CODE, DECLARATIONS, lookUniforms, newTexture} from './roundedCornersEffect.js';

// Buffers kept at once, such as the desktop's, the overview's, its workspace thumbnail's and the app grid's.
const BUFFERS = 4;
// Places remembered while none of them is rendered.
const MISSES = 16;
// A buffer unused for this long is dropped, unless it's the sharpest.
const KEEP_USEC = 2 * GLib.USEC_PER_SEC;
// A buffer drawn this recently counts as shown.
const SHOWN_USEC = 100 * 1000;
// A window whose size changed this recently counts as being resized, even when frames are slow.
const RESIZE_USEC = 500 * 1000;
// A window being resized that outgrows its buffer gets one this much larger than it needs, so it outgrows few.
const GROWTH = 1.25;
// How far from a whole pixel a projected value still counts as whole.
const EPSILON = 1e-3;

const isWhole = v => Math.abs(v - Math.round(v)) < EPSILON;

function samePlace(a, b) {
    return a.key === b.key && a.x1 === b.x1 && a.y1 === b.y1 && a.shiftX === b.shiftX && a.shiftY === b.shiftY &&
        a.width === b.width && a.height === b.height;
}

/**
 * The effect's shader, to share between windows, as Cogl builds a program for each snippet.
 *
 * @returns {Cogl.Snippet}
 */
export function newSnippet() {
    // Before Mutter 48.6 and 49.1, JavaScript can only set a pipeline's uniforms number by number, so a vector is four.
    const declarations = DECLARATIONS.replace(/uniform vec4 (\w+);/g, `uniform float $1Parts[4];
#define $1 vec4($1Parts[0], $1Parts[1], $1Parts[2], $1Parts[3])`);
    return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, declarations, CODE);
}

// Draws by itself, and is an offscreen effect only for others that look for one on a window.
export const SharpRoundedCornersEffect = GObject.registerClass(
class SharpRoundedCornersEffect extends Clutter.OffscreenEffect {
    /**
     * @param {Cogl.Snippet} snippet - From newSnippet().
     * @param {RoundedCornersEffect} effect - Tracks the window's border removal, picture opacity and HDR.
     */
    constructor(snippet, effect) {
        super();
        this._snippet = snippet;
        this._effect = effect;
        this._uniforms = new Map();
        this._locations = new Map();
        // As last drawn.
        this._borderRemoval = 0;
        this._template = null;
        // Most recently drawn first.
        this._buffers = [];
        // Where a moving window is rendered, a frame at a time.
        this._moving = null;
        this._misses = [];
        this._last = null;
        this._wokeAt = 0;
        this._point = new Graphene.Vec4();
        this._color = new Cogl.Color();
    }

    /**
     * As RoundedCornersEffect.update().
     *
     * @param {number[]} bounds
     * @param {object} look
     * @param {string} border
     * @param {boolean} declared
     */
    update(bounds, look, border, declared) {
        // The width of the border it hides can change alone.
        let changed = this._effect.borderRemoval !== this._borderRemoval;
        for (const [name, values] of lookUniforms(bounds, look, border, declared)) {
            if (this._uniforms.get(name)?.every((value, i) => value === values[i]))
                continue;
            changed = true;
            this._uniforms.set(name, values);
            for (const buffer of this._allBuffers())
                this._upload(buffer.pipeline, name, values);
        }
        if (this.enabled && changed)
            this.queue_repaint();
    }

    // Moved between a window and its picture, it keeps its buffers, as GJS keeps replaced ones until it collects.
    vfunc_set_actor(actor) {
        for (const buffer of this._allBuffers())
            buffer.stale = true;
        this._last = null;
        super.vfunc_set_actor(actor);
    }

    vfunc_set_enabled(enabled) {
        this._release();
        super.vfunc_set_enabled(enabled);
    }

    // As Clutter does, a window too large for the GPU's textures is drawn without the effect.
    vfunc_paint(node, paintContext, flags) {
        try {
            this._paint(node, paintContext, flags);
        } catch (e) {
            if (!(e instanceof GLib.Error))
                throw e;
            this._release();
            node.add_child(Clutter.ActorNode.new(this.get_actor(), -1));
        }
    }

    _paint(node, paintContext, flags) {
        const dirty = (flags & Clutter.EffectPaintFlags.ACTOR_DIRTY) !== 0;
        if (dirty) {
            for (const buffer of this._allBuffers())
                buffer.stale = true;
        }
        this._prune();

        // Reading a lone window's framebuffer would put off mutter's drawing into it.
        const framebuffer = paintContext.get_redraw_clip() ? paintContext.get_framebuffer() : null;
        const place = this._placement(framebuffer, dirty);

        // A new buffer may only replace one that isn't shown any more.
        const room = this._buffers.length < BUFFERS ||
            GLib.get_monotonic_time() - this._buffers.at(-1).drawn > SHOWN_USEC;

        // On screen, a place gets its density's buffer once asked for again, as when an animation ends.
        let buffer = this._buffers.find(b => b.place.key === place.key);
        if (!buffer && room && this._settled(framebuffer, place)) {
            this._misses = [];
            buffer = this._newBuffer();
            this._buffers = [buffer, ...this._buffers.slice(0, BUFFERS - 1)];
        }
        if (buffer && (buffer.stale || samePlace(buffer.place, place) || this._settled(framebuffer, place))) {
            this._fill(node, buffer, place, framebuffer);
            this._draw(node, buffer, place.texelScale, place.smear);
            return;
        }

        // Until then, each frame is rendered at its place, as mutter draws it, so a moving window is drawn sharp.
        this._misses = [place, ...this._misses.slice(0, MISSES - 1)];
        this._moving ??= this._newBuffer(true);
        this._fill(node, this._moving, place, framebuffer);
        this._draw(node, this._moving, place.texelScale, place.smear);
        // A density without room for a buffer of its own stays moving, so it isn't asked for again.
        if (buffer || room)
            this.queue_repaint();
    }

    _allBuffers() {
        return this._moving ? [...this._buffers, this._moving] : this._buffers;
    }

    // Whether the place was asked for just before, or the paint is off screen, where it's rendered at once.
    _settled(framebuffer, place) {
        return this._misses.some(miss => samePlace(miss, place)) ||
            !this.get_actor().get_stage().peek_stage_views().some(view => view.get_framebuffer() === framebuffer);
    }

    // Where an actor-local point lands in the framebuffer, in its pixels.
    _project(transform, [vx, vy, vw, vh], x, y) {
        const p = transform.transform_vec4(this._point.init(x, y, 0, 1));
        return [(p.get_x() / p.get_w() / 2 + 0.5) * vw + vx, (0.5 - p.get_y() / p.get_w() / 2) * vh + vy];
    }

    // A clean paint through the same transform as the last one keeps its place.
    _placement(framebuffer, dirty) {
        if (!framebuffer) {
            const scale = this.get_actor().get_resource_scale();
            return this._fit(true, scale, scale);
        }
        const modelview = framebuffer.get_modelview_matrix();
        const last = this._last;
        if (!dirty && last?.framebuffer === framebuffer && last.modelview.equal_fast(modelview))
            return last.place;

        const transform = modelview.multiply(framebuffer.get_projection_matrix());
        const viewport = framebuffer.get_viewport4fv();
        const [ox, oy] = this._project(transform, viewport, 0, 0);
        const [rx, ry] = this._project(transform, viewport, 100, 0);
        const [dx, dy] = this._project(transform, viewport, 0, 100);
        const scaleX = (rx - ox) / 100;
        const scaleY = (dy - oy) / 100;

        // Rotated, mirrored and magnified paints are buffered at the actor's resource scale.
        const scale = this.get_actor().get_resource_scale();
        const aligned = Math.abs(ry - oy) < 0.1 && Math.abs(dx - ox) < 0.1 &&
            scaleX > 0 && scaleY > 0 && Math.max(scaleX, scaleY) <= scale + EPSILON;
        const place = aligned ? this._fit(true, scaleX, scaleY, ox, oy) : this._fit(false, scale, scale);
        this._last = {framebuffer, modelview, place};
        return place;
    }

    // The paint volume at a density, in a buffer whose pixels line up with the framebuffer's from ox, oy.
    _fit(aligned, densityX, densityY, ox = 0, oy = 0) {
        const actor = this.get_actor();
        const volume = actor.get_paint_volume();
        let [x1, y1, x2, y2] = [0, 0, actor.width, actor.height];
        if (volume) {
            const origin = volume.get_origin();
            [x1, y1, x2, y2] = [origin.x, origin.y, origin.x + volume.get_width(), origin.y + volume.get_height()];
        }
        x1 = Math.floor(x1);
        y1 = Math.floor(y1);
        const startX = ox + densityX * x1;
        const startY = oy + densityY * y1;
        return {
            key: `${densityX.toFixed(4)} ${densityY.toFixed(4)}`,
            aligned, densityX, densityY, x1, y1,
            shiftX: aligned ? Math.max(0, startX - Math.floor(startX + EPSILON)) : 0,
            shiftY: aligned ? Math.max(0, startY - Math.floor(startY + EPSILON)) : 0,
            width: Math.ceil((Math.ceil(x2) - x1) * densityX - EPSILON) + 2,
            height: Math.ceil((Math.ceil(y2) - y1) * densityY - EPSILON) + 2,
            texelScale: (densityX + densityY) / 2,
            // As with Clutter's buffer, the window is blurred by up to a texel unless it lands pixel for pixel.
            smear: aligned && [densityX, densityY, ox, oy].every(isWhole) ? 0 : 1,
        };
    }

    _newBuffer(moving = false) {
        if (!this._template) {
            const context = this.get_actor().get_context().get_backend().get_cogl_context();
            this._template = Cogl.Pipeline.new(context);
            this._template.add_snippet(this._snippet);
            this._template.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        }
        const buffer = {
            pipeline: this._template.copy(),
            framebuffer: null,
            size: [0, 0],
            box: new Clutter.ActorBox(),
            place: null,
            resized: 0,
            moving,
            stale: true,
            drawn: 0,
            // All of it, in actor pixels: [x, y, width, height].
            area: [0, 0, 0, 0],
            // Values last uploaded for each draw.
            values: {},
        };
        for (const [name, values] of this._uniforms)
            this._upload(buffer.pipeline, name, values);
        return buffer;
    }

    // Renders the window into the buffer, unless it already holds it at that place.
    _fill(node, buffer, place, framebuffer) {
        if (!buffer.place || !samePlace(buffer.place, place) || this._oversized(buffer)) {
            this._place(buffer, place, framebuffer);
            buffer.stale = true;
        }
        if (!buffer.stale)
            return;
        const layer = Clutter.LayerNode.new_to_framebuffer(buffer.framebuffer, buffer.pipeline);
        node.add_child(layer);
        layer.add_child(Clutter.ActorNode.new(this.get_actor(), 255));
        buffer.stale = false;
    }

    // Larger than its place, once the window is no longer being resized.
    _oversized(buffer) {
        const [width, height] = buffer.size;
        return !buffer.moving && GLib.get_monotonic_time() - buffer.resized >= RESIZE_USEC &&
            (width > buffer.place.width || height > buffer.place.height);
    }

    // The sharpest monitor the window is drawn on, rather than the rounded-up resource scale.
    _movingScale(framebuffer) {
        const actor = this.get_actor();
        const views = actor.peek_stage_views();
        if (views.length > 0)
            return Math.max(...views.map(view => view.get_scale()));
        return actor.get_stage().peek_stage_views()
            .find(view => view.get_framebuffer() === framebuffer)?.get_scale() ?? actor.get_resource_scale();
    }

    // A large enough buffer is kept while the window is being resized, as GJS keeps replaced ones until it collects.
    _place(buffer, place, framebuffer) {
        // Cogl draws a frame at its end, so what already shows this buffer in it must be drawn first.
        framebuffer?.flush();
        const {densityX, densityY, x1, y1, shiftX, shiftY, width, height} = place;
        const now = GLib.get_monotonic_time();
        const resizing = now - buffer.resized < RESIZE_USEC;
        if (buffer.place?.width !== width || buffer.place?.height !== height)
            buffer.resized = now;
        buffer.place = place;
        const [bufferWidth, bufferHeight] = buffer.size;
        const fits = resizing || buffer.moving
            ? bufferWidth >= width && bufferHeight >= height
            : bufferWidth === width && bufferHeight === height;
        if (!fits) {
            // A moving window is drawn at most at its monitor's scale, so its buffer is made that large at once.
            let most = place;
            if (buffer.moving) {
                const scale = this._movingScale(framebuffer);
                most = this._fit(false, scale, scale);
            }
            const growth = resizing && !buffer.moving ? GROWTH : 1;
            buffer.size = [Math.max(width, most.width), Math.max(height, most.height)].map(v => Math.ceil(v * growth));
            const context = this.get_actor().get_context().get_backend().get_cogl_context();
            buffer.framebuffer = Cogl.Offscreen.new_with_texture(newTexture(context, this._effect.hdr, ...buffer.size));
            buffer.framebuffer.allocate();
            buffer.framebuffer.orthographic(0, 0, ...buffer.size, -1, 1);
            buffer.pipeline.set_layer_texture(0, buffer.framebuffer.get_texture());
        }
        const modelview = new Graphene.Matrix().init_scale(densityX, densityY, 1);
        modelview.translate(new Graphene.Point3D({x: shiftX - x1 * densityX, y: shiftY - y1 * densityY, z: 0}));
        buffer.framebuffer.set_modelview_matrix(modelview);

        const left = x1 - shiftX / densityX;
        const top = y1 - shiftY / densityY;
        buffer.area = [left, top, buffer.size[0] / densityX, buffer.size[1] / densityY];
        buffer.box.init(left, top, left + width / densityX, top + height / densityY);
    }

    _draw(node, buffer, texelScale, smear) {
        const actor = this.get_actor();
        const {unit, borderRemoval, pictureOpacity} = this._effect;
        this._borderRemoval = borderRemoval;
        const drawn = {
            fboMap: this._effect.mapArea(buffer.area),
            texelScale: [texelScale * unit],
            smear: [smear],
            borderRemovalWidth: [borderRemoval],
            pictureOpacity: [pictureOpacity],
        };
        for (const [name, values] of Object.entries(drawn)) {
            if (!buffer.values[name]?.every((value, i) => value === values[i])) {
                buffer.values[name] = values;
                this._upload(buffer.pipeline, name, values);
            }
        }
        const opacity = actor.get_paint_opacity() / 255;
        this._color.init_from_4f(opacity, opacity, opacity, opacity);
        buffer.pipeline.set_color(this._color);

        // Only the part of the buffer its place takes.
        const pipelineNode = Clutter.PipelineNode.new(buffer.pipeline);
        node.add_child(pipelineNode);
        const {width, height} = buffer.place;
        pipelineNode.add_texture_rectangle(buffer.box, 0, 0, width / buffer.size[0], height / buffer.size[1]);

        buffer.drawn = GLib.get_monotonic_time();
        if (buffer !== this._moving && this._buffers[0] !== buffer)
            this._buffers = [buffer, ...this._buffers.filter(b => b !== buffer)];
    }

    // After a pause, age buffers from the last frame so sibling views stay; once active past SHOWN_USEC, age from now.
    _prune() {
        const all = this._allBuffers();
        if (all.length === 0)
            return;
        const now = GLib.get_monotonic_time();
        const latest = Math.max(...all.map(buffer => buffer.drawn));
        const paused = now - latest >= SHOWN_USEC;
        if (paused)
            this._wokeAt = now;
        else if (now - this._wokeAt < SHOWN_USEC)
            return;
        const reference = paused ? latest : now;
        if (all.every(buffer => reference - buffer.drawn < KEEP_USEC))
            return;
        const [kept] = this._buffers.filter(buffer => buffer.place.aligned)
            .sort((a, b) => b.place.texelScale - a.place.texelScale);
        this._buffers = this._buffers.filter(buffer => buffer === kept || reference - buffer.drawn < KEEP_USEC);
        if (this._moving && reference - this._moving.drawn >= KEEP_USEC)
            this._moving = null;
    }

    _upload(pipeline, name, values) {
        if (!this._locations.has(name)) {
            const parts = values.length === 1 ? [name] : values.map((_value, i) => `${name}Parts[${i}]`);
            this._locations.set(name, parts.map(part => pipeline.get_uniform_location(part)));
        }
        this._locations.get(name).forEach((location, i) => pipeline.set_uniform_1f(location, values[i]));
    }

    _release() {
        this._template = null;
        this._buffers = [];
        this._moving = null;
        this._misses = [];
        this._last = null;
        this._wokeAt = 0;
    }
});
