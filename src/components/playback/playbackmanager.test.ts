import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PlaybackManagerEvent } from 'apps/legacy/features/playback/constants/playbackManagerEvent';
import { PluginType } from 'constants/pluginType';
import Events from 'utils/events';

import { PlaybackManager } from './playbackmanager';

const { players } = vi.hoisted(() => ({ players: [] as unknown[] }));

vi.mock('apps/legacy/features/playback/utils/mediaSegmentManager', () => ({ bindMediaSegmentManager: vi.fn() }));
vi.mock('apps/legacy/features/playback/utils/mediaSessionSubscriber', () => ({ bindMediaSessionSubscriber: vi.fn() }));
vi.mock('components/alert', () => ({ default: vi.fn() }));
vi.mock('components/apphost', () => ({ appHost: { supports: () => false } }));
vi.mock('components/loading/loading', () => ({ default: { show: vi.fn(), hide: vi.fn() } }));
vi.mock('components/pluginManager', () => ({
    pluginManager: { ofType: (type: string) => type === 'mediaplayer' ? players : [] }
}));
vi.mock('lib/globalize', () => ({ default: { translate: (key: string) => key } }));
vi.mock('lib/jellyfin-apiclient', () => {
    const apiClient = {
        getCurrentUser: () => Promise.resolve({ Configuration: {} }),
        getCurrentUserId: () => 'user',
        getEndpointInfo: () => Promise.resolve({ IsInNetwork: true }),
        getSavedEndpointInfo: () => ({ IsInNetwork: true }),
        // The titles of a disc are no items.
        getItem: (_userId: string, id: string) => id === 'disc' ? Promise.resolve({ Id: id }) : Promise.reject(new Error('not found'))
    };
    return { ServerConnections: { getApi: () => ({}), getApiClient: () => apiClient } };
});
vi.mock('scripts/settings/appSettings', () => ({
    default: { enableAutomaticBitrateDetection: () => false, maxStreamingBitrate: () => 1 }
}));
vi.mock('scripts/settings/userSettings', () => ({ enableCinemaMode: () => false }));
vi.mock('utils/bitrateTest', () => ({}));
vi.mock('./skipsegment.ts', () => ({ bindSkipSegment: vi.fn() }));

/** Creates a player of this device. */
const createPlayer = (properties: object = {}) => ({
    type: PluginType.MediaPlayer,
    isLocalPlayer: true,
    canPlayMediaType: () => true,
    canPlayItem: () => true,
    getDeviceProfile: vi.fn(() => Promise.resolve({ CodecProfiles: [], DirectPlayProfiles: [], TranscodingProfiles: [] })),
    getVolume: vi.fn(),
    setVolume: vi.fn(),
    play: vi.fn<(options: object) => Promise<void>>(() => Promise.resolve()),
    ...properties
});

/** Creates a player of a native app, which gets a list of items and plays them by itself. */
const createNativePlayer = (properties: object = {}) => createPlayer({ priority: -1, getPlaylist: () => Promise.resolve([]), ...properties });

describe('PlaybackManager', () => {
    const disc = { Id: 'disc', ServerId: 'server', MediaType: 'Video', Type: 'Movie' };
    const title = {
        isDiscTitle: true,
        items: [ disc ],
        mediaSourceId: 'title',
        startPositionTicks: 20,
        audioStreamIndex: 1,
        subtitleStreamIndex: -1,
        fullscreen: true
    };

    const createPlaybackManager = (...available: unknown[]) => {
        players.splice(0, players.length, ...available);
        return new PlaybackManager();
    };

    /** The web player gets as far as this without a server. */
    const createWebPlayer = () => createPlayer({ getDeviceProfile: vi.fn(() => new Promise(() => undefined)) });

    beforeEach(() => {
        players.length = 0;
    });

    it('should let the player of a native app play a title of a disc and tell how it ended', async () => {
        const result = { positionTicks: 40 };
        const playDiscTitle = vi.fn<(options: object) => Promise<typeof result>>(() => Promise.resolve(result));
        const player = createNativePlayer({ playDiscTitle });

        expect(await createPlaybackManager(createWebPlayer(), player).play({ ...title })).toBe(result);
        expect(player.play).not.toHaveBeenCalled();
        expect(playDiscTitle).toHaveBeenCalledTimes(1);
        expect(playDiscTitle).toHaveBeenCalledWith(expect.objectContaining({
            items: [ expect.objectContaining({ Id: 'disc' }) ],
            mediaSourceId: 'title',
            startPositionTicks: 20,
            audioStreamIndex: 1,
            subtitleStreamIndex: -1
        }));
    });

    it('should tell if that player couldn\'t play the title', async () => {
        const player = createNativePlayer({ playDiscTitle: () => Promise.resolve(null) });
        expect(await createPlaybackManager(player).play({ ...title })).toBeNull();
    });

    it('should say that nothing plays if that player breaks', async () => {
        const playbackManager = createPlaybackManager(createNativePlayer({ playDiscTitle: () => Promise.reject(new Error('broken')) }));
        const onCancelled = vi.fn();
        Events.on(playbackManager, PlaybackManagerEvent.PlaybackCancelled, onCancelled);

        expect(await playbackManager.play({ ...title })).toBeUndefined();
        expect(onCancelled).toHaveBeenCalledTimes(1);
        expect(playbackManager.getCurrentPlayer()).toBeFalsy();
    });

    it.each([
        [ 'an older native app', createNativePlayer() ],
        [ 'an external app', createPlayer({ priority: -2, isExternalPlayer: true }) ],
        [ 'an external app that says it could', createNativePlayer({ isExternalPlayer: true, playDiscTitle: vi.fn() }) ]
    ])('should not give a title of a disc to %s', async (_name, player) => {
        const webPlayer = createWebPlayer();
        void createPlaybackManager(webPlayer, player).play({ ...title });

        await vi.waitFor(() => expect(webPlayer.getDeviceProfile).toHaveBeenCalled());
        expect(player.getDeviceProfile).not.toHaveBeenCalled();
        expect(player.play).not.toHaveBeenCalled();
    });

    it('should count the videos that start here, other than the titles of a disc', async () => {
        const playbackManager = createPlaybackManager(createNativePlayer({ playDiscTitle: () => Promise.resolve(null) }));
        await playbackManager.play({ ...title });
        expect(playbackManager.playedVideos).toBe(0);

        // A theme song
        await playbackManager.play({ items: [ disc ], fullscreen: false }).catch(() => undefined);
        expect(playbackManager.playedVideos).toBe(0);

        await playbackManager.play({ items: [ disc ] }).catch(() => undefined);
        expect(playbackManager.playedVideos).toBe(1);
    });

    it('should let that player go on playing after it has replaced the music', async () => {
        const stop = vi.fn(() => Promise.resolve());
        const music = createPlayer({
            name: 'music',
            canPlayMediaType: (type: string) => type === 'Audio',
            currentTime: () => 0,
            duration: () => 1,
            isMuted: () => false,
            paused: () => false,
            stop,
            streamInfo: { item: { Id: 'song' }, mediaSource: { Id: 'song' } }
        });
        const playDiscTitle = vi.fn(() => Promise.resolve({ positionTicks: 40 }));
        const playbackManager = createPlaybackManager(music, createNativePlayer({ playDiscTitle }));
        vi.spyOn(console, 'debug').mockReturnValue(undefined);
        playbackManager.setActivePlayer(music, { id: 'music' });

        for (let i = 1; i <= 2; i++) {
            expect(await playbackManager.play({ ...title })).toEqual({ positionTicks: 40 });
            expect(playDiscTitle).toHaveBeenCalledTimes(i);
        }
        expect(stop).toHaveBeenCalledTimes(1);
        expect(playbackManager.getCurrentPlayer()).toBeFalsy();
    });

    it('should play everything else as before', async () => {
        const playDiscTitle = vi.fn();
        for (const player of [ createNativePlayer(), createNativePlayer({ playDiscTitle }) ]) {
            await createPlaybackManager(createWebPlayer(), player).play({ items: [ disc ], startPositionTicks: 20 });
            expect(player.play).toHaveBeenCalledWith(expect.objectContaining({ startPositionTicks: 20 }));
        }
        expect(playDiscTitle).not.toHaveBeenCalled();
    });
});
