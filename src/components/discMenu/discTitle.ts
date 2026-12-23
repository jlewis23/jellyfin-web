import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { history } from 'RootAppRouter';

import { PlaybackManagerEvent } from 'apps/legacy/features/playback/constants/playbackManagerEvent';
import { playbackManager } from 'components/playback/playbackmanager';
import { appRouter } from 'components/router/appRouter';
import shell from 'scripts/shell';
import Events, { type Event } from 'utils/events';

import { hasTitleEnded } from './hasTitleEnded';
import { PlayerPageWatcher } from './playerPage';

/** A title that a disc's menu starts, such as the movie. */
export interface DiscTitle {
    /** The media source to play. For the disc's main title it has the item's own id. */
    MediaSourceId?: string | null;
    RunTimeTicks: number;
    StartPositionTicks: number;
    /** The tracks chosen in the disc's menus, if any were. A subtitle track of -1 means none. */
    AudioStreamIndex?: number | null;
    SubtitleStreamIndex?: number | null;
}

export interface DiscTitleResult {
    /** Whether the title played to its end, rather than being stopped. */
    hasEnded: boolean;
    positionTicks: number;
}

interface PlaybackStopInfo {
    state?: { PlayState?: { PositionTicks?: number | null } };
    nextItem?: BaseItemDto | null;
}

/**
 * Gets the player on another device, such as a TV, if the viewer has chosen one.
 * @returns The player, or undefined if videos play on this device.
 */
export function getRemotePlayer() {
    const player = playbackManager.getCurrentPlayer();
    return player && !player.isLocalPlayer ? player : undefined;
}

/**
 * Plays something until it stops.
 * @param options What to play.
 * @returns How it stopped, or null if it couldn't start.
 */
function playUntilStopped(options: Record<string, unknown>): Promise<PlaybackStopInfo | null> {
    return new Promise((resolve, reject) => {
        let hasStarted = false;
        const onPlaybackStart = () => {
            hasStarted = true;
        };
        const onPlaybackStop = (_e: Event, info: PlaybackStopInfo) => {
            // Whatever played before stops first.
            if (hasStarted) {
                finish(info);
            }
        };
        const onPlaybackCancelled = () => finish(null);

        const stopListening = () => {
            Events.off(playbackManager, PlaybackManagerEvent.PlaybackStart, onPlaybackStart);
            Events.off(playbackManager, PlaybackManagerEvent.PlaybackStop, onPlaybackStop);
            Events.off(playbackManager, PlaybackManagerEvent.PlaybackCancelled, onPlaybackCancelled);
        };
        const finish = (info: PlaybackStopInfo | null) => {
            stopListening();
            resolve(info);
        };

        Events.on(playbackManager, PlaybackManagerEvent.PlaybackStart, onPlaybackStart);
        Events.on(playbackManager, PlaybackManagerEvent.PlaybackStop, onPlaybackStop);
        Events.on(playbackManager, PlaybackManagerEvent.PlaybackCancelled, onPlaybackCancelled);
        playbackManager.play(options).then((result?: { positionTicks: number } | null) => {
            if (result) {
                // The player of a native app, which has closed by now. It sends no events.
                finish({ state: { PlayState: { PositionTicks: result.positionTicks } } });
            } else if (!hasStarted || !playbackManager.getCurrentPlayer()?.isLocalPlayer) {
                // Players hide failures. If nothing plays here, no event would ever end the wait.
                finish(null);
            }
        }, (err: unknown) => {
            stopListening();
            reject(err);
        });
    });
}

/** Waits until other dialogs are closed, such as the one that says why a title can't be played. */
export async function waitForDialogs() {
    // That opens as soon as the app is done with changing pages.
    await appRouter.ready();
    await new Promise(resolve => {
        setTimeout(resolve, 0);
    });

    let dialog: Element | null;
    while ((dialog = document.querySelector('.dialog.opened'))) {
        const openDialog = dialog;
        await new Promise(resolve => {
            openDialog.addEventListener('close', resolve);
        });
    }
}

/**
 * Plays a title that a disc's menu started, in the normal player.
 * @param item The disc image.
 * @param title The title.
 * @returns How it ended, or null if the viewer moved on to something else instead of going back to the menu.
 */
export async function playDiscTitle(item: BaseItemDto, title: DiscTitle): Promise<DiscTitleResult | null> {
    const isMainTitle = title.MediaSourceId === item.Id;
    const playerPage = new PlayerPageWatcher();
    let stopInfo: PlaybackStopInfo | null;

    try {
        stopInfo = await playUntilStopped({
            isDiscTitle: true,
            // The menu is open on this device, so its titles don't belong on another one.
            enableRemotePlayers: false,
            // The item's chapters and thumbnails are those of the main title.
            items: [ isMainTitle ? item : { ...item, Chapters: [], Trickplay: null } ],
            mediaSourceId: title.MediaSourceId,
            startPositionTicks: title.StartPositionTicks,
            audioStreamIndex: title.AudioStreamIndex,
            subtitleStreamIndex: title.SubtitleStreamIndex,
            fullscreen: true
        });

        // Players leave fullscreen when they close. The sooner it is back for the menu, the less a phone turns its screen.
        shell.enableFullscreen();
        await playerPage.waitUntilClosed();
        await waitForDialogs();
    } finally {
        playerPage.stop();
    }

    const openItemId = new URLSearchParams(history.location.search).get('id') ?? undefined;
    // The viewer may also have moved the title to another device.
    if (stopInfo?.nextItem || openItemId !== item.Id || getRemotePlayer()) {
        return null;
    }

    if (!stopInfo) {
        return { hasEnded: false, positionTicks: title.StartPositionTicks };
    }

    const positionTicks = Math.floor(stopInfo.state?.PlayState?.PositionTicks ?? 0);
    return { hasEnded: hasTitleEnded(positionTicks, title.RunTimeTicks), positionTicks };
}
