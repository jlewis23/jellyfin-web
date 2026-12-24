import { beforeEach, describe, expect, it, vi } from 'vitest';

import Events from 'utils/events';

import { playbackManager } from './playbackmanager';
import './remotecontrolautoplay';

vi.mock('./playbackmanager', () => ({
    playbackManager: {
        currentMediaSource: vi.fn(),
        getPlayerState: () => ({ NowPlayingItem: { Id: 'item', ServerId: 'server' }, PlayState: { PositionTicks: 50 } }),
        getPlaylist: () => Promise.resolve([ { Id: 'item' } ]),
        play: vi.fn(),
        stop: vi.fn(() => Promise.resolve())
    }
}));

describe('Going on with a video on another device', () => {
    const here = { isLocalPlayer: true };
    const tv = { isLocalPlayer: false };

    const changePlayer = async (mediaSource: object) => {
        vi.mocked(playbackManager.currentMediaSource).mockReturnValue(mediaSource);
        Events.trigger(playbackManager, 'playerchange', [ tv, {}, here ]);
        await new Promise(resolve => {
            setTimeout(resolve, 0);
        });
    };

    beforeEach(() => {
        vi.mocked(playbackManager.play).mockReset();
        vi.mocked(playbackManager.stop).mockClear();
    });

    it('should play it there from the same position', async () => {
        await changePlayer({ Id: 'item' });
        expect(playbackManager.stop).toHaveBeenCalledWith(here);
        expect(playbackManager.play).toHaveBeenCalledWith({ ids: [ 'item' ], serverId: 'server', startPositionTicks: 50, startIndex: 0 }, tv);
    });

    it.each([ [ 'DVD', { DvdTitleNumber: 2 } ], [ 'Blu-ray', { BlurayPlaylistNumber: 0 } ] ])('should not play the movie instead of another title of a %s', async (_disc, mediaSource) => {
        await changePlayer(mediaSource);
        expect(playbackManager.stop).toHaveBeenCalledWith(here);
        expect(playbackManager.play).not.toHaveBeenCalled();
    });
});
