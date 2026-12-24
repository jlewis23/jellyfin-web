import { history } from 'RootAppRouter';

import { playbackManager } from 'components/playback/playbackmanager';
import { pluginManager } from 'components/pluginManager';
import { PluginType } from 'constants/pluginType';

/**
 * Gets the address of the page that is open. Dialogs on top of it, such as menus, don't change it.
 * @returns The address.
 */
export const getPage = () => history.location.pathname + history.location.search;

/**
 * Gets the player on another device, such as a TV, if the viewer has chosen one.
 * @returns The player, or undefined if videos play on this device.
 */
export function getRemotePlayer() {
    const player = playbackManager.getCurrentPlayer();
    return player && !player.isLocalPlayer ? player : undefined;
}

/**
 * Checks whether the viewer is in a SyncPlay group. Those only play whole items, and not the titles of a disc.
 * @returns _true_ if they are.
 */
export function isInSyncPlayGroup(): boolean {
    return !!pluginManager.firstOfType(PluginType.SyncPlay)?.instance.Manager.isSyncPlayEnabled();
}

/**
 * Takes note of where the viewer is now.
 * @returns A function that tells whether they have moved on since: to another page, video or device, or into a SyncPlay
 * group.
 */
export function markPlace(): () => boolean {
    const page = getPage();
    // Native players and external apps open above the page, and may not tell that they play.
    const { playedVideos } = playbackManager;
    return () => getPage() !== page || playbackManager.playedVideos !== playedVideos || !!getRemotePlayer() || isInSyncPlayGroup();
}
