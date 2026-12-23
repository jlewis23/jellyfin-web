import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Events from 'utils/events';

import { playbackManager } from './playback/playbackmanager';
import { setThemeMediaAllowed } from './themeMediaPlayer';

const { getThemeMedia } = vi.hoisted(() => ({ getThemeMedia: vi.fn() }));

vi.mock('@jellyfin/sdk/lib/utils/api/library-api', () => ({ getLibraryApi: () => ({ getThemeMedia }) }));
vi.mock('hooks/useItem', () => ({ getItemQuery: (_api: unknown, id: string) => id }));
vi.mock('lib/jellyfin-apiclient', () => ({
    ServerConnections: { getApi: () => ({}), getApiClient: () => ({ getCurrentUserId: () => 'user' }) }
}));
vi.mock('scripts/settings/userSettings', () => ({
    currentSettings: { enableThemeSongs: () => true, enableThemeVideos: () => false }
}));
vi.mock('utils/query/queryClient', () => ({ queryClient: { query: (id: string) => Promise.resolve({ Id: id, Type: 'Movie' }) } }));
vi.mock('./playback/playbackmanager', () => ({
    playbackManager: { play: vi.fn(), stop: vi.fn(), isPlaying: vi.fn(), currentItem: vi.fn() }
}));

describe('theme songs', () => {
    const player = {};

    /** Opens the page of an item that has a theme song. */
    const showItem = async (id: string) => {
        getThemeMedia.mockResolvedValue({ data: { ThemeSongsResult: { OwnerId: id, Items: [ { Id: `song-${id}`, MediaType: 'Audio' } ] } } });
        document.dispatchEvent(new CustomEvent('viewshow', { detail: { params: { serverId: 'server', id } } }));
        await vi.advanceTimersByTimeAsync(0);
    };

    /** The player has loaded something, which plays now. */
    const start = async (id: string) => {
        vi.mocked(playbackManager.currentItem).mockReturnValue({ Id: id });
        Events.trigger(playbackManager, 'playbackstart', [ player ]);
        await vi.advanceTimersByTimeAsync(0);
    };

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.mocked(playbackManager.play).mockReset().mockResolvedValue(undefined);
        vi.mocked(playbackManager.isPlaying).mockReset().mockReturnValue(false);
        // Pages without an item end what the last test has played.
        document.dispatchEvent(new CustomEvent('viewshow', { detail: {} }));
        vi.mocked(playbackManager.stop).mockReset();
    });

    afterEach(() => {
        setThemeMediaAllowed(true);
        vi.useRealTimers();
    });

    it('should play on the pages of items', async () => {
        await showItem('movie');
        await start('song-movie');
        expect(playbackManager.play).toHaveBeenCalledWith(expect.objectContaining({ items: [ expect.objectContaining({ Id: 'song-movie' }) ] }));
        expect(playbackManager.stop).not.toHaveBeenCalled();
    });

    it('should not start while they are not allowed', async () => {
        setThemeMediaAllowed(false);
        await showItem('movie');
        expect(playbackManager.play).not.toHaveBeenCalled();

        setThemeMediaAllowed(true);
        await showItem('movie');
        expect(playbackManager.play).toHaveBeenCalledTimes(1);
    });

    it('should stop if they were still loading when that changed', async () => {
        await showItem('movie');
        setThemeMediaAllowed(false);
        await start('song-movie');
        expect(playbackManager.stop).toHaveBeenCalledExactlyOnceWith(player);
    });

    it('should leave everything else alone', async () => {
        await showItem('movie');
        setThemeMediaAllowed(false);
        await start('movie');
        expect(playbackManager.stop).not.toHaveBeenCalled();
    });
});
