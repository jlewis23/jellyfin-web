import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';

import { hasDiscMenu } from './discMenu';

/** The last check of each page. */
const checks = new WeakMap<HTMLElement, object>();

/**
 * Shows the buttons of a page that open a disc's menu, but only if there is a menu to open.
 * @param page The page.
 * @param item The item that the page shows.
 * @param canPlay Whether the viewer can play it.
 */
export async function reloadDiscMenuButton(page: HTMLElement, item: BaseItemDto, canPlay: boolean) {
    const check = {};
    checks.set(page, check);

    const buttons = page.querySelectorAll('.btnDiscMenu');
    for (const button of buttons) {
        button.classList.add('hide');
    }

    // By the time the answers arrive, the page may show another item, or the viewer may have chosen another device.
    if (canPlay && await hasDiscMenu(item) && checks.get(page) === check) {
        for (const button of buttons) {
            button.classList.remove('hide');
        }
    }
}
