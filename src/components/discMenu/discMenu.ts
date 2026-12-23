import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { isAxiosError } from 'axios';

import { BlurayMenuPlayer, isBlurayMenuSupported } from 'components/blurayMenu/blurayMenu';
import { DvdMenuPlayer } from 'components/dvdMenu/dvdMenu';
import { playbackManager } from 'components/playback/playbackmanager';
import { setThemeMediaAllowed } from 'components/themeMediaPlayer';
import toast from 'components/toast/toast';
import globalize from 'lib/globalize';
import shell from 'scripts/shell';

import { getItemApi, sendRequest } from './discMenuApi';
import { DiscMenuRemote } from './discMenuRemote';
import { getRemotePlayer, isInSyncPlayGroup, markPlace } from './viewer';

/** The disc whose menu is open on this device, or about to open somewhere. */
let openDisc: BaseItemDto | undefined;
let remote: DiscMenuRemote | undefined;

/**
 * Checks whether an item is a disc image whose menus the viewer can use now, on the device that plays videos.
 * @param item The item.
 * @returns _true_ if it is.
 */
export async function hasDiscMenu(item: BaseItemDto): Promise<boolean> {
    if (item.VideoType !== 'Iso' || (item.IsoType !== 'Dvd' && item.IsoType !== 'BluRay')) {
        return false;
    }

    if (isInSyncPlayGroup()) {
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

/** Runs a disc's menu in place of whatever else this device shows and plays. */
async function takeOver(menu: BlurayMenuPlayer | DvdMenuPlayer) {
    // On phones the menus fill the screen, as videos do.
    shell.enableFullscreen();
    // They also end the music, as videos do. The disc's page shows again after each title, but must not start its theme
    // song then.
    setThemeMediaAllowed(false);
    playbackManager.stop();
    try {
        await menu.run();
    } finally {
        setThemeMediaAllowed(true);
        shell.disableFullscreen();
    }
}

/** Shows the menus on this device. */
async function showMenuHere(item: BaseItemDto) {
    const menu = item.IsoType === 'BluRay' ? new BlurayMenuPlayer(item) : new DvdMenuPlayer(item);
    const hasMovedOn = markPlace();
    try {
        // This takes a while if the disc's drive has to wake up first, for example.
        await menu.open();
        if (!hasMovedOn()) {
            await takeOver(menu);
        }
    } finally {
        menu.close();
    }
}

/**
 * Shows the menus of a disc image, on the device that plays videos now.
 * @param item The item.
 */
export async function showDiscMenu(item: BaseItemDto) {
    // The viewer may press the button twice. They may also open another disc while the first one still takes its time.
    if (openDisc && openDisc.Id === item.Id) {
        return;
    }

    openDisc = item;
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
        if (openDisc === item) {
            openDisc = undefined;
        }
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
