/**
 * Window style from a custom style's values
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

const black = (blur, spread, alpha) => ({dx: 0, dy: 0, blur, spread, color: [0, 0, 0, alpha]});

const OUTLINE = {outlineWidth: 1, outlineOffset: -1, outlineColor: [1, 1, 1, 0.07]};
const NO_OUTLINE = {outlineWidth: 0, outlineOffset: 0, outlineColor: [0, 0, 0, 0]};
const TILED = {...NO_OUTLINE, shadow: [{dx: 0, dy: 0, blur: 0, spread: 1, color: [0, 0, 0.0235, 0.12]}]};
const MAXIMIZED = {...NO_OUTLINE, shadow: []};

// libadwaita's own window style, light and in normal contrast, as tools/window-style.js prints it.
export const LIBADWAITA = {
    normal: {
        radii: [15, 15, 15, 15],
        focused: {...OUTLINE, shadow: [black(14, 5, 0.15), black(5, 2, 0.1), black(0, 1, 0.05)]},
        backdrop: {...OUTLINE, shadow: [black(10, 5, 0.08), black(0, 1, 0.05)]},
    },
    tiled: {radii: [0, 0, 0, 0], focused: TILED, backdrop: TILED},
    maximized: {radii: [0, 0, 0, 0], focused: MAXIMIZED, backdrop: MAXIMIZED},
};

const [MAIN] = LIBADWAITA.normal.focused.shadow;

const opaque = ([r, g, b]) => [r, g, b, 1];

// outline-offset for each position, in outline widths.
const OUTLINE_OFFSETS = {inside: -1, center: -0.5, outside: 0};

/**
 * Builds the window style from custom values.
 *
 * @param {object} values - By settings key.
 * @param {number[]} accent - The desktop's accent color, as RGBA.
 * @param {function(string): ?number[]} readColor - Reads a color of the values as RGBA.
 * @returns {object} As tools/window-style.js prints one.
 */
export function customStyle(values, accent, readColor) {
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
    const [or, og, ob, oa] = readColor(outlineColor) ?? opaque(OUTLINE.outlineColor);
    const [r, g, b, a] = readColor(shadowColor) ?? opaque(MAIN.color);
    const angle = shadowAngle * Math.PI / 180;
    const outline = {
        outlineWidth,
        outlineOffset: OUTLINE_OFFSETS[outlinePosition] * outlineWidth,
        outlineColor: [or, og, ob, oa * outlineOpacity],
    };
    const focusedOutline = outlineAccent ? {outlineWidth: 2, outlineOffset: -1, outlineColor: accent} : outline;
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
