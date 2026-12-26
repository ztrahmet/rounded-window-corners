import test from 'node:test';
import assert from 'node:assert/strict';
import {LIBADWAITA} from './customStyle.js';
import {SHADOW_SLOTS, compileShadow, compileStyle, shadowExtent} from './shadowProfile.js';

const adwaita = [
    {dx: 0, dy: 0, blur: 14, spread: 5, color: [0, 0, 0, 0.15]},
    {dx: 0, dy: 0, blur: 5, spread: 2, color: [0, 0, 0, 0.10]},
    {dx: 0, dy: 0, blur: 0, spread: 1, color: [0, 0, 0, 0.05]},
];
const empty = {shape: [0, 0, 0, 0], color: [0, 0, 0, 0]};

test('no layers fills every slot with nothing', () => {
    assert.deepEqual(compileShadow([]), Array(SHADOW_SLOTS).fill(empty));
    assert.equal(shadowExtent([]), 0);
});

test('libadwaita\'s shadow fills three slots, as GTK sizes it', () => {
    const s = compileShadow(adwaita);
    assert.deepEqual(s.slice(0, 3), [
        {shape: [0, 0, 5, 7], color: [0, 0, 0, 0.15]},
        {shape: [0, 0, 2, 2.5], color: [0, 0, 0, 0.10]},
        {shape: [0, 0, 1, 0], color: [0, 0, 0, 0.05]},
    ], 'half the blur, and 0 for the unblurred layer');
    assert.deepEqual(s.slice(3), Array(SHADOW_SLOTS - 3).fill(empty));
});

test('as in GTK, only a blur below 0.01 px is drawn unblurred', () => {
    const sigma = blur => compileShadow([{dx: 0, dy: 0, blur, spread: 0, color: [0, 0, 0, 1]}])[0].shape[3];
    assert.equal(sigma(0.009), 0);
    assert.equal(sigma(0.01), 0.005);
    assert.equal(sigma(0.5), 0.25);
});

test('each layer keeps its own offset and color, in GTK\'s order', () => {
    const s = compileShadow([
        {dx: 4, dy: 0, blur: 2, spread: 0, color: [1, 0, 0, 0.25]},
        {dx: 0, dy: 8, blur: 2, spread: -1, color: [0, 0, 1, 0.75]},
    ]);
    assert.deepEqual(s[0], {shape: [4, 0, 0, 1], color: [1, 0, 0, 0.25]});
    assert.deepEqual(s[1], {shape: [0, 8, -1, 1], color: [0, 0, 1, 0.75]});
});

test('the extent covers the widest layer, offsets included', () => {
    assert.equal(shadowExtent(adwaita), 26, '5px spread + 3 sigma of a 14px blur');
    const offset = [{dx: 3, dy: 4, blur: 0, spread: 0, color: [0, 0, 0, 0.5]}];
    assert.equal(shadowExtent(offset), 5, 'an unblurred layer reaches only its offset');
    assert.equal(shadowExtent([{dx: 0, dy: 0, blur: 0, spread: -4, color: [0, 0, 0, 1]}]), 0);
});

test('more layers than slots leaves out the faintest and keeps the order', () => {
    const alphas = [0.01, 0.5, 0.02, 0.4, 0.03, 0.3, 0.2, 0.1];
    const s = compileShadow(alphas.map(a => ({dx: 0, dy: 0, blur: 2, spread: 0, color: [0, 0, 0, a]})));
    assert.deepEqual(s.map(slot => slot.color[3]), [0.5, 0.4, 0.03, 0.3, 0.2, 0.1]);
});

test('a compiled style has each look\'s slots, and room for both looks of each state', () => {
    const style = LIBADWAITA;
    const {normal, tiled, maximized} = compileStyle(style);
    assert.deepEqual([normal.reach, tiled.reach, maximized.reach], [27, 2, 1],
        'the shadow, the tiled line, nothing; and a pixel');
    assert.deepEqual(normal.focused.slots, compileShadow(style.normal.focused.shadow));
    assert.deepEqual(normal.backdrop.slots, compileShadow(style.normal.backdrop.shadow));
    assert.deepEqual([normal.draws, tiled.draws, maximized.draws], [true, true, false],
        'a maximized window draws nothing');
    const unlined = {
        ...style.tiled,
        focused: {...style.tiled.focused, shadow: []},
        backdrop: {...style.tiled.backdrop, shadow: []},
    };
    assert.equal(compileStyle({...style, tiled: unlined}).tiled.draws, false);
    const rounded = {...unlined, backdrop: {...unlined.backdrop, radii: [0, 0, 4, 4]}};
    assert.equal(compileStyle({...style, tiled: rounded}).tiled.draws, true, 'corners alone, in one look');
    const outside = compileStyle({
        ...style,
        normal: {...style.normal, focused: {...style.normal.focused, outlineWidth: 30, outlineOffset: 0}},
    });
    assert.equal(outside.normal.reach, 31, 'an outline wider than the shadow');
});

test('kept rounded, tiled and maximized have the normal corners and outline, inside, and their own shadow', () => {
    const outlined = (look, outlineOffset) => ({...look, outlineWidth: 3, outlineOffset, outlineColor: [1, 0, 0, 1]});
    const {focused, backdrop} = LIBADWAITA.normal;
    const {normal, tiled, maximized, rounded} = compileStyle({
        ...LIBADWAITA,
        normal: {focused: outlined(focused, 0), backdrop: outlined(backdrop, -5)},
    });
    assert.equal(rounded.normal, normal, 'the same look, so switching redraws no normal window');
    for (const [state, own] of [[rounded.tiled, tiled], [rounded.maximized, maximized]]) {
        assert.deepEqual([state.focused.radii, state.backdrop.radii], [normal.focused.radii, normal.backdrop.radii]);
        assert.deepEqual([state.focused.outlineWidth, state.focused.outlineColor], [3, normal.focused.outlineColor]);
        assert.deepEqual([state.focused.outlineOffset, state.backdrop.outlineOffset], [-3, -5], 'none of it outside');
        assert.deepEqual([state.focused.slots, state.backdrop.slots], [own.focused.slots, own.backdrop.slots]);
    }
    assert.deepEqual([rounded.tiled.reach, rounded.maximized.reach], [2, 1], 'room for the tiled line, and a pixel');
});
