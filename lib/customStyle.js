/**
 * Window style from a custom style's values
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import {FALLBACK_CSS, parseStylesheet, readWindowStyle} from './cssParse.js';
import {drawnColor, parseColor} from './cssValues.js';

// libadwaita's own window style, light and in normal contrast.
const LIBADWAITA = readWindowStyle([parseStylesheet(FALLBACK_CSS)],
    {dark: false, highContrast: false, rtl: false, colorName: () => null});

const [MAIN] = LIBADWAITA.normal.focused.shadow;

const opaque = ([r, g, b]) => [r, g, b, 1];

// outline-offset for each position, in outline widths.
const OUTLINE_OFFSETS = {inside: -1, center: -0.5, outside: 0};

// One that cannot be read gives the fallback.
const drawn = (css, fallback) => drawnColor(parseColor(css, () => null) ?? fallback);

/**
 * Builds the window style from custom values.
 *
 * @param {object} values - By settings key.
 * @param {string} accent - The desktop's accent color, as CSS.
 * @returns {object} Like readWindowStyle().
 */
export function customStyle(values, accent) {
    const {
        'corner-radius': radius,
        'outline-width': outlineWidth,
        'outline-position': outlinePosition,
        'outline-color': outlineColor,
        'outline-opacity': outlineOpacity,
        'outline-accent': outlineAccent,
        'shadow-angle': shadowAngle,
        'shadow-distance': shadowDistance,
        'shadow-blur': shadowBlur,
        'shadow-color': shadowColor,
        'shadow-opacity': shadowOpacity,
    } = values;
    const [or, og, ob, oa] = drawn(outlineColor, opaque(LIBADWAITA.normal.focused.outlineColor));
    const [r, g, b, a] = drawn(shadowColor, opaque(MAIN.color));
    const angle = shadowAngle * Math.PI / 180;
    const outline = {
        outlineWidth,
        outlineOffset: OUTLINE_OFFSETS[outlinePosition] * outlineWidth,
        outlineColor: [or, og, ob, oa * outlineOpacity],
    };
    const focusedOutline = outlineAccent ? {outlineWidth: 2, outlineOffset: -1, outlineColor: drawn(accent)} : outline;
    const tint = layer => ({...layer, color: [r, g, b, layer.color[3] * a * shadowOpacity / MAIN.color[3]]});
    // libadwaita's layers blend only with its own values. With others, its softest one is the whole shadow.
    const unchanged = shadowDistance === 0 && shadowBlur === MAIN.blur && shadowOpacity === MAIN.color[3];
    const scale = shadowBlur / MAIN.blur;
    const light = layers => unchanged ? layers : [{
        ...layers[0],
        dx: -shadowDistance * Math.cos(angle),
        dy: shadowDistance * Math.sin(angle),
        blur: layers[0].blur * scale,
        spread: layers[0].spread * scale,
    }];
    // libadwaita's look, with the custom outline where it has one.
    const look = (base, custom, shadow) => ({
        ...custom,
        outlineWidth: base.outlineWidth > 0 ? custom.outlineWidth : 0,
        shadow: shadow.map(tint).filter(layer => layer.color[3] > 0),
    });
    const state = ({radii, focused, backdrop}, shadow = layers => layers) => ({
        radii,
        focused: look(focused, focusedOutline, shadow(focused.shadow)),
        backdrop: look(backdrop, outline, shadow(backdrop.shadow)),
    });
    return {
        normal: {...state(LIBADWAITA.normal, light), radii: [radius, radius, radius, radius]},
        tiled: state(LIBADWAITA.tiled),
        maximized: state(LIBADWAITA.maximized),
    };
}
