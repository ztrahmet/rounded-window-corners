/**
 * Rounded corners Clutter shader effect
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

import {SHADOW_SLOTS} from './shadowProfile.js';

// Clutter sets each uniform as a single value, so every shadow layer has uniforms of its own.
const SLOTS = Array.from({length: SHADOW_SLOTS}, (_, i) => i);
// A window whose size changed this recently counts as being resized, even when frames are slow.
const RESIZE_MS = 500;
// HDR buffers grow in steps of this many actor pixels.
const HDR_STEP = 128;

export const DECLARATIONS = `
// In style pixels, as all lengths here; the radii run clockwise from top-left.
uniform vec4 bounds;
uniform vec4 radii;

// stylePixel = fboMap.xy + texCoord * fboMap.zw
uniform vec4 fboMap;
uniform float texelScale;
uniform float smear;
uniform float borderRemovalWidth;
uniform float clip;
uniform float pictureOpacity;
// 1 when the app tells mutter where its frame is in its picture.
uniform float declared;

uniform float outlineWidth;
uniform float outlineOffset;
uniform vec4 outlineColor;

// Per layer: (dx, dy, spread, sigma) and its color.
${SLOTS.map(i => `uniform vec4 shadowShape${i};\nuniform vec4 shadowColor${i};`).join('\n')}

const float PI = 3.14159265;

float coverage(float distance) {
    return clamp(0.5 - distance * texelScale, 0.0, 1.0);
}

float cornerRadius(vec4 corners, vec2 p) {
    vec2 side = p.x < 0.0 ? corners.xw : corners.yz;
    return p.y < 0.0 ? side.x : side.y;
}

float sdRoundRect(vec2 p, vec2 halfSize, float r) {
    vec2 q = abs(p) - halfSize + r;
    // As in CSS, the outline around a square corner is square too.
    if (r <= 0.0)
        return max(q.x, q.y);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

// Toolkits' own shadows fade to 5/255 or less by the edge of their picture.
const float CLEAR = 10.0 / 255.0;

float alphaAt(sampler2D picture, vec2 p) {
    return texture2D(picture, (p - fboMap.xy) / fboMap.zw).a;
}

// The most opaque of the frame's outermost pixels, a third and two thirds along each edge.
float edgeAlpha(sampler2D picture) {
    vec2 near = bounds.xy + 0.5 / texelScale;
    vec2 far = bounds.zw - 0.5 / texelScale;
    vec2 a = mix(bounds.xy, bounds.zw, 1.0 / 3.0);
    vec2 b = mix(bounds.xy, bounds.zw, 2.0 / 3.0);
    float top = max(alphaAt(picture, vec2(a.x, near.y)), alphaAt(picture, vec2(b.x, near.y)));
    float bottom = max(alphaAt(picture, vec2(a.x, far.y)), alphaAt(picture, vec2(b.x, far.y)));
    float left = max(alphaAt(picture, vec2(near.x, a.y)), alphaAt(picture, vec2(near.x, b.y)));
    float right = max(alphaAt(picture, vec2(far.x, a.y)), alphaAt(picture, vec2(far.x, b.y)));
    return max(max(top, bottom), max(left, right));
}

// GTK's box shadow, from gsk/gpu/shaders/gskgpuboxshadow.glsl (LGPL-2.1-or-later).

// Abramowitz and Stegun 7.1.27.
vec2 erfApprox(vec2 x) {
    vec2 s = sign(x);
    vec2 a = abs(x);
    x = 1.0 + (0.278393 + (0.230389 + 0.078108 * (a * a)) * a) * a;
    x *= x;
    return s - s / (x * x);
}

float erfRange(vec2 x, float sigma) {
    vec2 fromTo = 0.5 - 0.5 * erfApprox(x / (sigma * sqrt(2.0)));
    return fromTo.y - fromTo.x;
}

// p measured inward from the corner.
float blurCorner(vec2 p, float r, float sigma) {
    if (r <= 0.0)
        return 0.0;
    p /= sigma;
    r /= sigma;
    if (min(p.x, p.y) <= -2.95 || max(p.x, p.y) - r >= 2.95)
        return 0.0;

    float start = max(p.y - 3.0, 0.0);
    float step = (min(p.y + 3.0, r) - start) / 7.0;
    float result = 0.0;
    for (int i = 0; i < 8; i++) {
        float y = start + float(i) * step;
        float t = (r - y) / r;
        float x = r - r * sqrt(max(1.0 - t * t, 0.0));
        result -= exp(-0.5 * (p.y - y) * (p.y - y)) / sqrt(2.0 * PI) * erfRange(vec2(-p.x, x - p.x), 1.0);
    }
    return step * result;
}

// Like GTK, an unblurred layer is a plain shape.
float shadowLayer(vec2 p, vec2 halfSize, vec4 corners, float spread, float sigma) {
    vec2 h = halfSize + spread;
    corners = max(corners + sign(corners) * spread, 0.0);
    if (sigma == 0.0)
        return coverage(sdRoundRect(p, h, cornerRadius(corners, p)));

    float shadow = erfRange(vec2(-h.x - p.x, h.x - p.x), sigma) * erfRange(vec2(-h.y - p.y, h.y - p.y), sigma);
    shadow -= blurCorner(p + h, corners.x, sigma);
    shadow -= blurCorner(vec2(h.x - p.x, p.y + h.y), corners.y, sigma);
    shadow -= blurCorner(h - p, corners.z, sigma);
    shadow -= blurCorner(vec2(p.x + h.x, h.y - p.y), corners.w, sigma);
    return shadow;
}

void shadowSlot(int i, out vec4 shape, out vec4 color) {
${SLOTS.map(i => `    ${i > 0 ? 'else ' : ''}if (i == ${i}) {
        shape = shadowShape${i};
        color = shadowColor${i};
    }`).join('\n')}
}

// Premultiplied. As in GTK, each layer is drawn over the ones before it.
vec4 shadow(vec2 p, vec2 halfSize, vec4 corners) {
    vec4 result = vec4(0.0);
    for (int i = 0; i < ${SHADOW_SLOTS}; i++) {
        vec4 shape, color;
        shadowSlot(i, shape, color);
        // The layers fill the slots from the first.
        if (color.a == 0.0)
            break;
        float a = color.a * shadowLayer(p - shape.xy, halfSize, corners, shape.z, shape.w);
        result = vec4(color.rgb * a, a) + result * (1.0 - a);
    }
    return result;
}

// Where to take the color that replaces the app's own border.
vec2 removalSample(vec2 p, vec2 halfSize, float r, float d) {
    vec2 q = abs(p) - halfSize + r;
    vec2 edge = halfSize - abs(p);
    float reach = borderRemovalWidth + (0.5 + smear) / texelScale;

    // Near an edge, as along the sides, so the arc doesn't pull the app's border lines in.
    if (q.x <= 0.0 || q.y <= 0.0 || min(edge.x, edge.y) < reach)
        return p - sign(p) * max(vec2(reach) - edge, 0.0);

    // Parallel to the nearer edge, so lines running into the arc stay straight.
    bool alongY = edge.x < edge.y;
    vec2 dir = alongY ? vec2(0.0, -sign(p.y)) : vec2(-sign(p.x), 0.0);
    float inward = dot(dir, -sign(p) * normalize(q));
    return p + dir * max(reach + d, 0.0) / max(inward, 0.25);
}
`;

export const CODE = `
// Already applied to cogl_color_out, but not to what is added to it.
float opacity = cogl_color_in.a;
// The outline and shadow fade with the window's picture, as libadwaita draws them in it.
float drawnOpacity = opacity * pictureOpacity;

float removalWidth = borderRemovalWidth > 0.0 ? borderRemovalWidth + 2.0 * smear / texelScale : 0.0;

// Cutting the border off moves the window's edge, and so its outline and shadow, in.
vec2 halfSize = (bounds.zw - bounds.xy) * 0.5 - clip * removalWidth;
removalWidth *= 1.0 - clip;

vec2 p = fboMap.xy + cogl_tex_coord0_in.xy * fboMap.zw - (bounds.xy + bounds.zw) * 0.5;
vec4 corners = min(radii, min(halfSize.x, halfSize.y));
float r = cornerRadius(corners, p);
float d = sdRoundRect(p, halfSize, r);

// Deeper inside the window there is nothing to replace or draw over. An app that doesn't say where its frame is, and
// leaves the edges of its picture clear, draws its own corners and shadow inside them.
if (d > -(max(removalWidth, -outlineOffset) + 0.5 / texelScale) &&
        (declared > 0.5 || edgeAlpha(cogl_sampler0) > CLEAR)) {
    float content = coverage(d);

    float removalBand = content - coverage(d + removalWidth);
    if (removalBand > 0.0) {
        vec2 st = cogl_tex_coord0_in.xy + (removalSample(p, halfSize, r, d) - p) / fboMap.zw;
        cogl_color_out = mix(cogl_color_out, texture2D(cogl_sampler0, st) * opacity, removalBand / content);
    }

    // GTK clips the window's background and its content each, over a shadow drawn only outside.
    if (content < 1.0) {
        float uncovered = 1.0 - content;
        // Once at fractional scales, so edges don't pulse as the window moves.
        float layer = smear > 0.0 ? 1.0 : uncovered;
        cogl_color_out = mix(cogl_color_out, shadow(p, halfSize, corners) * layer * drawnOpacity, uncovered * layer);
    }

    // GTK draws the outline over the window and its shadow.
    float outlineBand = coverage(d - outlineOffset - outlineWidth) - coverage(d - outlineOffset);
    float oa = outlineBand * outlineColor.a;
    cogl_color_out = cogl_color_out * (1.0 - oa) + vec4(outlineColor.rgb, 1.0) * oa * drawnOpacity;
}
`;

/**
 * The uniforms a look sets, by name.
 *
 * @param {number[]} bounds - Frame rect [x1, y1, x2, y2], in style pixels.
 * @param {object} look - A look from compileStyle().
 * @param {string} border - How the app's own border is hidden: 'off', 'clip', or else extended.
 * @param {boolean} declared - Whether the app tells mutter where its frame is in its picture.
 * @returns {Array<[string, number[]]>}
 */
export function lookUniforms(bounds, look, border, declared) {
    return [
        ['clip', [border === 'clip' ? 1 : 0]],
        ['bounds', bounds],
        ['declared', [declared ? 1 : 0]],
        ['radii', look.radii],
        ['outlineWidth', [look.outlineWidth]],
        ['outlineOffset', [look.outlineOffset]],
        ['outlineColor', look.outlineColor],
        ...look.slots.flatMap(({shape, color}, i) => [[`shadowShape${i}`, shape], [`shadowColor${i}`, color]]),
    ];
}

/**
 * How much further than its width an app blurs its own border: one pixel at a fractional scale.
 *
 * @param {Meta.WindowActor} actor
 * @returns {number} In style pixels; none for a stretched buffer, like a video player's 1x1 one.
 */
function appBlur(actor) {
    const content = actor.get_texture();
    const buffer = content.get_texture();
    // A new window has none yet in an X11 session.
    if (!buffer)
        return 0;
    const [, width, height] = content.get_preferred_size();
    const scale = Math.sqrt(buffer.get_width() * buffer.get_height() / (width * height));
    return scale > 1 && scale % 1 !== 0 ? 1 / scale : 0;
}

/**
 * The window actor's child that holds the app's picture.
 *
 * @param {Meta.WindowActor} actor
 * @returns {Clutter.Actor}
 */
export function picture(actor) {
    return actor.get_children().find(child => child.constructor.$gtype.name.startsWith('MetaSurface'));
}

/**
 * Whether a monitor blends values above SDR white, for which mutter's own buffers hold floats.
 *
 * @param {Clutter.StageView} view
 * @returns {boolean}
 */
export function showsHdr(view) {
    const state = view.color_state;
    return state instanceof Clutter.ColorStateParams &&
        state.required_format() === Clutter.EncodingRequiredFormat.FP16;
}

// Mutter 49 and 50 tone-map offscreen buffers to the actor's color state, so gamma-blended HDR views need it.
function needsViewColorState(view) {
    return showsHdr(view) && !view.color_state.equals(view.color_state.get_blending(true));
}

/**
 * A buffer to draw a window into, in floats for HDR, which 8 bits would clip at SDR white.
 *
 * @param {Cogl.Context} context
 * @param {boolean} hdr - As RoundedCornersEffect.hdr.
 * @param {number} width
 * @param {number} height
 * @returns {Cogl.Texture2D}
 */
export function newTexture(context, hdr, width, height) {
    return hdr
        ? Cogl.Texture2D.new_with_format(context, width, height, Cogl.PixelFormat.RGBA_FP_16161616_PRE)
        : Cogl.Texture2D.new_with_size(context, width, height);
}

// GNOME 48-50 use Shell.GLSLEffect; GNOME 51 replaced it with Clutter.ShaderEffect snippets.
const ShaderEffectBase = GObject.registerClass(Shell.GLSLEffect
    ? class GlslShaderEffect extends Shell.GLSLEffect {
        vfunc_build_pipeline() {
            this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE, false);
        }

        _upload(name, values) {
            this.set_uniform_float(this.get_uniform_location(name), values.length, values);
            this.queue_repaint();
        }
    }
    : class SnippetShaderEffect extends Clutter.ShaderEffect {
        vfunc_get_static_snippet() {
            return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE);
        }

        _upload(name, values) {
            this.set_uniform_float(name, values.length, values);
        }
    });

export const RoundedCornersEffect = GObject.registerClass(
class RoundedCornersEffect extends ShaderEffectBase {
    /**
     * @param {Meta.WindowActor} windowActor - The window drawn, whether the effect goes on it or on its picture.
     */
    constructor(windowActor) {
        super();
        this._windowActor = windowActor;
        this.unit = 1;
        this._smear = 0;
        this._borderWidth = 0;
        this._appBlur = 0;
        this._pictureWidth = 0;
        this._pictureHeight = 0;
        this._resizeTimeoutId = 0;
        this._picture = null;
        this._uniforms = new Map();
        this._active = true;
    }

    // What the shader reads from the window is set as it changes, even when an X11 window isn't drawn again.
    vfunc_set_actor(actor) {
        this.get_actor()?.disconnectObject(this);
        this._windowActor.disconnectObject(this);
        this._picture?.disconnectObject(this);
        this._clearResizeTimeout();
        super.vfunc_set_actor(actor);
        if (!actor)
            return;
        actor.connectObject('stage-views-changed', () => this._stageViewsChanged(),
            'resource-scale-changed', () => this._setTexelScale(), this);
        this._windowActor.connectObject('damaged', () => this._pictureCommitted(),
            'child-added', () => this._watchPicture(), this);
        this._watchPicture();
        this._setTexelScale();
        this._stageViewsChanged();
    }

    vfunc_set_enabled(enabled) {
        super.vfunc_set_enabled(enabled);
        if (!enabled)
            return;
        for (const [name, values] of this._uniforms)
            this._upload(name, values);
    }

    /**
     * @param {boolean} active - Whether the window is being rounded by any effect.
     */
    setActive(active) {
        this._active = active;
        if (!active) {
            this._clearResizeTimeout();
        } else if (this._borderWidth > 0) {
            [, this._pictureWidth, this._pictureHeight] = this._windowActor.get_texture().get_preferred_size();
            this._setAppBlur();
        }
    }

    /**
     * Where Clutter places the framebuffer for this volume, as in clutter_offscreen_effect_pre_paint().
     *
     * @param {Clutter.PaintVolume} volume - The one Clutter sizes the framebuffer from.
     */
    mapFramebuffer(volume) {
        const origin = volume.get_origin();
        const width = volume.get_width();
        const height = volume.get_height();
        const spanX = Math.round(width) + 3;
        const spanY = Math.round(height) + 3;
        const x = Math.ceil(origin.x + width + 0.75) - spanX;
        const y = Math.ceil(origin.y + height + 0.75) - spanY;
        this._setUniform('fboMap', this.mapArea([x, y, spanX, spanY]));
    }

    /**
     * @param {number[]} area - [x, y, width, height], in actor pixels.
     * @returns {number[]} The same in style pixels, from the corner of the window's picture.
     */
    mapArea([x, y, width, height]) {
        // At fractional scales, mutter moves a Wayland window's picture onto the monitor's pixels, by part of one.
        if (this._picture !== this.get_actor()) {
            const transform = this._picture.get_transform();
            x -= transform.get_x_translation();
            y -= transform.get_y_translation();
        }
        return [x, y, width, height].map(v => v / this.unit);
    }

    _setTexelScale() {
        this._setUniform('texelScale', [this.get_actor().get_resource_scale() * this.unit]);
    }

    // Mutter sets an X11 window's opacity on its picture, which the window can swap for a new one.
    // An effect on the picture itself is drawn at that opacity already.
    _watchPicture() {
        this._picture?.disconnectObject(this);
        this._picture = picture(this._windowActor);
        const within = this._picture !== this.get_actor();
        const setOpacity = () => this._setUniform('pictureOpacity', [within ? this._picture.opacity / 255 : 1]);
        this._picture.connectObject('notify::opacity', setOpacity, this);
        setOpacity();
    }

    // Fractional scales blur the window by up to a texel. Off screen, keep the last value, as Clutter does.
    _stageViewsChanged() {
        const views = this.get_actor().peek_stage_views();
        if (views.length > 0)
            this._smear = Math.max(...views.map(view => view.get_scale())) % 1 === 0 ? 0 : 1;
        this._setUniform('smear', [this._smear]);
    }

    /** @returns {boolean} Whether its buffers hold floats, for HDR. */
    get hdr() {
        return false;
    }

    // A resize keeps the app's scale, so it's read at the end, as GJS keeps each buffer read until it collects garbage.
    _pictureCommitted() {
        if (this._borderWidth === 0 || !this._active)
            return;
        // A wide border is hidden with pixels from further inside than the area the app says it drew.
        if (this._borderWidth > 1)
            this.get_actor().queue_redraw();
        const [, width, height] = this._windowActor.get_texture().get_preferred_size();
        const resized = width !== this._pictureWidth || height !== this._pictureHeight;
        this._pictureWidth = width;
        this._pictureHeight = height;
        if (!resized) {
            this._setAppBlur();
            return;
        }
        this._clearResizeTimeout();
        // Cleared in vfunc_set_actor() when the effect is removed, as on disable.
        this._resizeTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESIZE_MS, () => {
            this._resizeTimeoutId = 0;
            const before = this.borderRemoval;
            this._setAppBlur();
            // Keep Windows Sharp reads borderRemoval on paint; wake it when the plain effect is off.
            if (!this.enabled && this.borderRemoval !== before)
                this.get_actor().queue_redraw();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearResizeTimeout() {
        if (this._resizeTimeoutId)
            GLib.source_remove(this._resizeTimeoutId);
        this._resizeTimeoutId = 0;
    }

    _setAppBlur() {
        this._appBlur = appBlur(this._windowActor);
        this._setBorderRemoval();
    }

    _setBorderRemoval() {
        this._setUniform('borderRemovalWidth', [this._borderWidth > 0 ? this._borderWidth + this._appBlur : 0]);
    }

    /** @returns {number} How far in the shader hides the app's border, in style pixels. */
    get borderRemoval() {
        return this._uniforms.get('borderRemovalWidth')[0];
    }

    /** @returns {number} The opacity of the window's picture, in 0..1. */
    get pictureOpacity() {
        return this._uniforms.get('pictureOpacity')[0];
    }

    // Outside a paint, setting a uniform repaints the window.
    _setUniform(name, values) {
        const last = this._uniforms.get(name);
        if (last && last.every((value, i) => value === values[i]))
            return;
        this._uniforms.set(name, values);
        if (this.enabled)
            this._upload(name, values);
    }

    /**
     * @param {number[]} bounds - As for lookUniforms().
     * @param {object} look
     * @param {string} border
     * @param {number} borderWidth
     * @param {boolean} declared
     * @param {number} unit - How many of its actor's pixels a style pixel takes.
     */
    update(bounds, look, border, borderWidth, declared, unit) {
        this.unit = unit;
        this._setTexelScale();
        const hiding = this._borderWidth > 0;
        this._borderWidth = border === 'off' ? 0 : borderWidth;
        for (const [name, values] of lookUniforms(bounds, look, border, declared))
            this._setUniform(name, values);
        if (this._borderWidth > 0 && !hiding)
            this._appBlur = appBlur(this._windowActor);
        this._setBorderRemoval();
    }
});

// For a window on an HDR monitor, which mutter's 8-bit buffer would clip at SDR white. Only these make their own,
// as GJS keeps each buffer made in JavaScript until it collects garbage.
export const HdrRoundedCornersEffect = GObject.registerClass(
class HdrRoundedCornersEffect extends RoundedCornersEffect {
    vfunc_create_texture(context, width, height) {
        return newTexture(context, true, width, height);
    }

    // In steps, so a resize takes few new buffers. On the window's picture, the size stays exact, as the effect that
    // animates the window bends or shades all of its own buffer.
    mapFramebuffer(volume) {
        if (this.get_actor() === this._windowActor) {
            volume.set_width(Math.ceil(volume.get_width() / HDR_STEP) * HDR_STEP);
            volume.set_height(Math.ceil(volume.get_height() / HDR_STEP) * HDR_STEP);
        }
        super.mapFramebuffer(volume);
    }

    // Gives the window its own color state back, which _syncColorState() replaces.
    vfunc_set_actor(actor) {
        if (Shell.GLSLEffect)
            this._windowActor.unset_color_state();
        super.vfunc_set_actor(actor);
    }

    setActive(active) {
        super.setActive(active);
        this._syncColorState();
    }

    _stageViewsChanged() {
        super._stageViewsChanged();
        this._syncColorState();
    }

    // On the window's picture, ours is drawn into another effect's buffer, which has the window's own color state.
    _syncColorState() {
        const actor = this.get_actor();
        if (!Shell.GLSLEffect || actor !== this._windowActor)
            return;
        if (!this._active) {
            actor.unset_color_state();
            return;
        }
        const view = actor.peek_stage_views().find(needsViewColorState);
        if (view)
            actor.set_color_state(view.color_state);
    }

    get hdr() {
        return true;
    }
});

// Room for the shadow and outline, given to the offscreen effect after it.
// The effect is mapped here, not when painted, as GJS would keep each paint's buffers until it collects garbage.
export const ShadowRoomEffect = GObject.registerClass(
class ShadowRoomEffect extends Clutter.Effect {
    /**
     * @param {RoundedCornersEffect} effect
     */
    constructor(effect) {
        super();
        this._box = new Clutter.ActorBox();
        this._effect = effect;
    }

    /**
     * @param {number[]} box - [x1, y1, x2, y2], in actor pixels.
     * @returns {boolean} Whether the room changed.
     */
    setBox([x1, y1, x2, y2]) {
        const box = Clutter.ActorBox.new(x1, y1, x2, y2);
        if (box.equal(this._box))
            return false;
        this._box = box;
        return true;
    }

    // Clutter asks disabled effects too.
    vfunc_modify_paint_volume(volume) {
        if (this.enabled)
            volume.union_box(this._box);
        if (this._effect.enabled)
            this._effect.mapFramebuffer(volume);
        return true;
    }
});
