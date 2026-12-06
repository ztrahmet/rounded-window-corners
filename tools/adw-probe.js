#!@GJS@ -m
/**
 * Prints libadwaita's stylesheet
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

import Gio from 'gi://Gio';
import Adw from 'gi://Adw?version=1';

// The first call loads the library, which registers its resources.
const minor = Adw.get_minor_version();

function sheet(name) {
    const bytes = Gio.resources_lookup_data(
        `/org/gnome/Adwaita/styles/${name}`,
        Gio.ResourceLookupFlags.NONE);
    return new TextDecoder().decode(bytes.get_data());
}

// Before 1.9, libadwaita loads a sheet for the contrast, and before 1.8 one for the color scheme too.
const when = (query, name) => `@media ${query} {\n${sheet(name)}\n}\n`;

if (minor >= 9) {
    print(sheet('gtk.css'));
} else if (minor === 8) {
    print(when('(prefers-contrast: no-preference)', 'default.css') +
        when('(prefers-contrast: more)', 'high-contrast.css'));
} else {
    print(when('(prefers-contrast: no-preference)', 'base.css') +
        when('(prefers-contrast: more)', 'base-hc.css') +
        when('(prefers-color-scheme: light)', 'defaults-light.css') +
        when('(prefers-color-scheme: dark)', 'defaults-dark.css'));
}
