import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';

import { BlurayMenuPlayer, isBlurayMenuSupported } from 'components/blurayMenu/blurayMenu';
import { DvdMenuPlayer } from 'components/dvdMenu/dvdMenu';
import toast from 'components/toast/toast';
import globalize from 'lib/globalize';
import { ServerConnections } from 'lib/jellyfin-apiclient';

let isOpen = false;

/**
 * Checks whether an item is a disc image whose menus can be shown.
 * @param item The item.
 * @returns _true_ if it is.
 */
export async function hasDiscMenu(item: BaseItemDto): Promise<boolean> {
    if (item.VideoType !== 'Iso') {
        return false;
    }

    if (item.IsoType !== 'BluRay') {
        return item.IsoType === 'Dvd';
    }

    if (!isBlurayMenuSupported()) {
        return false;
    }

    // Blu-ray menus need software that not every server has.
    const apiClient = ServerConnections.getApiClient(item);
    try {
        return await apiClient?.getJSON(apiClient.getUrl('BlurayMenus/Support')) === true;
    } catch (err) {
        console.debug('[discMenu] the server does not know about Blu-ray menus', err);
        return false;
    }
}

/**
 * Shows the menus of a disc image.
 * @param item The item.
 */
export async function showDiscMenu(item: BaseItemDto) {
    if (isOpen) {
        return;
    }

    isOpen = true;
    try {
        await (item.IsoType === 'BluRay' ? new BlurayMenuPlayer(item) : new DvdMenuPlayer(item)).run();
    } catch (err) {
        console.error('[discMenu] failed to show the disc menu', err);
        // The server only runs a few Blu-ray menus at a time.
        const isServerBusy = (err as Response | undefined)?.status === 503;
        toast(globalize.translate(isServerBusy ? 'DiscMenuServerBusy' : 'ErrorDefault'));
    } finally {
        isOpen = false;
    }
}
