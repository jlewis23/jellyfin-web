import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { history } from 'RootAppRouter';

import { PlaybackManagerEvent } from 'apps/legacy/features/playback/constants/playbackManagerEvent';
import { playbackManager } from 'components/playback/playbackmanager';
import Events, { type Event } from 'utils/events';

import { hasTitleEnded } from './hasTitleEnded';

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

function waitUntilPlayerPageCloses(): Promise<void> {
    const isPlayerPageOpen = () => history.location.pathname === '/video';
    if (!isPlayerPageOpen()) {
        return Promise.resolve();
    }

    return new Promise(resolve => {
        const unlisten = history.listen(() => {
            if (!isPlayerPageOpen()) {
                unlisten();
                resolve();
            }
        });
    });
}

/**
 * Plays a title that a disc's menu started, in the normal player.
 * @param item The disc image.
 * @param title The title.
 * @returns How it ended, or null if the viewer moved on to something else instead of going back to the menu.
 */
export async function playDiscTitle(item: BaseItemDto, title: DiscTitle): Promise<DiscTitleResult | null> {
    const isMainTitle = title.MediaSourceId === item.Id;

    await playbackManager.play({
        // The item's chapters and thumbnails are those of the main title.
        items: [ isMainTitle ? item : { ...item, Chapters: [], Trickplay: null } ],
        mediaSourceId: title.MediaSourceId,
        startPositionTicks: title.StartPositionTicks,
        audioStreamIndex: title.AudioStreamIndex,
        subtitleStreamIndex: title.SubtitleStreamIndex,
        fullscreen: true
    });

    const stopInfo = await new Promise<PlaybackStopInfo>(resolve => {
        const onPlaybackStop = (_e: Event, info: PlaybackStopInfo) => {
            Events.off(playbackManager, PlaybackManagerEvent.PlaybackStop, onPlaybackStop);
            resolve(info);
        };
        Events.on(playbackManager, PlaybackManagerEvent.PlaybackStop, onPlaybackStop);
    });

    await waitUntilPlayerPageCloses();
    const openItemId = new URLSearchParams(history.location.search).get('id') ?? undefined;
    if (stopInfo.nextItem || openItemId !== item.Id) {
        return null;
    }

    const positionTicks = Math.floor(stopInfo.state?.PlayState?.PositionTicks ?? 0);
    return { hasEnded: hasTitleEnded(positionTicks, title.RunTimeTicks), positionTicks };
}
