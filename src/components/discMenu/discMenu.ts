import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { isAxiosError } from 'axios';

import { BlurayMenuPlayer, isBlurayMenuSupported } from 'components/blurayMenu/blurayMenu';
import { DvdMenuPlayer } from 'components/dvdMenu/dvdMenu';
import toast from 'components/toast/toast';
import globalize from 'lib/globalize';
import shell from 'scripts/shell';

import { getItemApi, sendRequest } from './discMenuApi';
import { DiscMenuRemote } from './discMenuRemote';
import { getRemotePlayer } from './discTitle';

let isOpen = false;
let remote: DiscMenuRemote | undefined;

/**
 * Checks whether an item is a disc image whose menus can be shown on the device that plays videos now.
 * @param item The item.
 * @returns _true_ if it is.
 */
export async function hasDiscMenu(item: BaseItemDto): Promise<boolean> {
    if (item.VideoType !== 'Iso' || (item.IsoType !== 'Dvd' && item.IsoType !== 'BluRay')) {
        return false;
    }

    const remotePlayer = getRemotePlayer();
    if (remotePlayer && !await remotePlayer.canShowDiscMenu?.()) {
        return false;
    }

    if (item.IsoType === 'Dvd') {
        return true;
    }

    if (!remotePlayer && !isBlurayMenuSupported()) {
        return false;
    }

    // Blu-ray menus need software that not every server has.
    try {
        return await sendRequest(getItemApi(item), 'GET', 'BlurayMenus/Support') === true;
    } catch (err) {
        console.debug('[discMenu] the server does not know about Blu-ray menus', err);
        return false;
    }
}

/** Shows the menus on this device. */
async function showMenuHere(item: BaseItemDto) {
    // On phones the menus fill the screen, as videos do.
    shell.enableFullscreen();
    try {
        await (item.IsoType === 'BluRay' ? new BlurayMenuPlayer(item) : new DvdMenuPlayer(item)).run();
    } finally {
        shell.disableFullscreen();
    }
}

/**
 * Shows the menus of a disc image, on the device that plays videos now.
 * @param item The item.
 */
export async function showDiscMenu(item: BaseItemDto) {
    if (isOpen) {
        return;
    }

    isOpen = true;
    try {
        const remotePlayer = getRemotePlayer();
        if (remotePlayer) {
            // The new menu replaces the one that may still be open on the TV.
            remote?.end();
            remote = new DiscMenuRemote(item, remotePlayer);
            await remote.open();
        } else {
            await showMenuHere(item);
        }
    } catch (err) {
        console.error('[discMenu] failed to show the disc menu', err);
        // The server only runs a few Blu-ray menus at a time.
        const isServerBusy = isAxiosError(err) && err.response?.status === 503;
        toast(globalize.translate(isServerBusy ? 'DiscMenuServerBusy' : 'ErrorDefault'));
    } finally {
        isOpen = false;
    }
}

/**
 * Goes back from a title that plays on another device to its disc's menu.
 * @param item The item that plays.
 */
export function returnToDiscMenu(item: BaseItemDto) {
    const remotePlayer = getRemotePlayer();
    if (!remotePlayer) {
        return;
    }

    // Another viewer may have opened the menu, or this one before the app was loaded again.
    if (!remote?.isActive) {
        remote = new DiscMenuRemote(item, remotePlayer);
        remote.followTitle();
    }
    remotePlayer.stop();
}
