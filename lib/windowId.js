/**
 * The ID of a single window in the settings: its class and title, on a line each
 *
 * @author     Ahmet Öztürk <141689708+ztrahmet@users.noreply.github.com>
 * @copyright  2026 Ahmet Öztürk
 * @license    GPL-3.0-or-later
 */

/**
 * @param {string} wmClass - Empty for any.
 * @param {string} title - Empty for any.
 * @returns {string}
 */
export function windowId(wmClass, title) {
    return `${wmClass}\n${title}`;
}

/**
 * @param {string} id
 * @returns {{wmClass: string, title: string}}
 */
export function parseWindowId(id) {
    const [wmClass, ...title] = id.split('\n');
    return {wmClass, title: title.join('\n')};
}
