import { history } from 'RootAppRouter';

import { playbackManager } from 'components/playback/playbackmanager';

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
 * Takes note of where the viewer is now.
 * @returns A function that tells whether they have moved on to another page or device since.
 */
export function markPlace(): () => boolean {
    const page = getPage();
    return () => getPage() !== page || !!getRemotePlayer();
}
