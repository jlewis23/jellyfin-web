import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { history } from 'RootAppRouter';

import { PlaybackManagerEvent } from 'apps/legacy/features/playback/constants/playbackManagerEvent';
import { playbackManager } from 'components/playback/playbackmanager';
import shell from 'scripts/shell';
import Events from 'utils/events';

import { playDiscTitle } from './discTitle';

vi.mock('RootAppRouter', () => ({ history: { location: { pathname: '/details', search: '?id=disc' } } }));
vi.mock('components/playback/playbackmanager', () => ({ playbackManager: { play: vi.fn(), getCurrentPlayer: vi.fn() } }));
vi.mock('components/pluginManager', () => ({ pluginManager: { firstOfType: () => ({ instance: { Manager: { isSyncPlayEnabled } } }) } }));
vi.mock('components/router/appRouter', () => ({ appRouter: { ready: () => Promise.resolve() } }));
vi.mock('scripts/shell', () => ({ default: { enableFullscreen: vi.fn() } }));

const { isSyncPlayEnabled } = vi.hoisted(() => ({ isSyncPlayEnabled: vi.fn() }));

const SECOND = 10_000_000;

describe('playDiscTitle', () => {
    const item = { Id: 'disc', Chapters: [ {} ] } as BaseItemDto;
    const title = { MediaSourceId: 'title', RunTimeTicks: 100 * SECOND, StartPositionTicks: 20 * SECOND };

    const start = () => Events.trigger(playbackManager, PlaybackManagerEvent.PlaybackStart);

    const stop = (seconds: number, nextItem?: unknown) => Events.trigger(playbackManager, PlaybackManagerEvent.PlaybackStop, [
        { state: { PlayState: { PositionTicks: seconds * SECOND } }, nextItem }
    ]);

    /** Plays the title in a player that does this once it is asked to. */
    const play = (action: () => void, isPlaying = true) => {
        vi.mocked(playbackManager.play).mockImplementation(() => {
            action();
            return Promise.resolve();
        });
        vi.mocked(playbackManager.getCurrentPlayer).mockReturnValue(isPlaying ? { isLocalPlayer: true } : null);
        return playDiscTitle(item, title);
    };

    /** Plays the title in the player of a native app, which only tells how it ended. */
    const playNative = (result: { positionTicks: number } | null | undefined) => {
        vi.mocked(playbackManager.play).mockResolvedValue(result);
        vi.mocked(playbackManager.getCurrentPlayer).mockReturnValue(null);
        return playDiscTitle(item, title);
    };

    beforeEach(() => {
        document.body.innerHTML = '';
        Object.assign(history.location, { pathname: '/details', search: '?id=disc' });
        isSyncPlayEnabled.mockReturnValue(false);
        vi.mocked(shell.enableFullscreen).mockReset();
    });

    it('should tell whether the title ended or was left', async () => {
        const left = play(start);
        await Promise.resolve();
        stop(40);
        expect(await left).toEqual({ hasEnded: false, positionTicks: 40 * SECOND });

        const ended = play(start);
        await Promise.resolve();
        stop(99);
        expect(await ended).toEqual({ hasEnded: true, positionTicks: 99 * SECOND });
    });

    it('should play the title by itself, without the main title\'s chapters', async () => {
        await play(() => {
            start();
            stop(40);
        });

        expect(playbackManager.play).toHaveBeenCalledWith(expect.objectContaining({
            isDiscTitle: true,
            enableRemotePlayers: false,
            items: [ expect.objectContaining({ Id: 'disc', Chapters: [] }) ],
            mediaSourceId: 'title',
            startPositionTicks: 20 * SECOND
        }));
    });

    it('should go back to the menu if the title can\'t start', async () => {
        const cancelled = await play(() => Events.trigger(playbackManager, PlaybackManagerEvent.PlaybackCancelled), false);
        expect(cancelled).toEqual({ hasEnded: false, positionTicks: 20 * SECOND });

        // Not every failure has an event.
        expect(await play(() => undefined, false)).toEqual(cancelled);
    });

    it('should take it from the player of a native app how the title ended', async () => {
        expect(await playNative({ positionTicks: 100 * SECOND })).toEqual({ hasEnded: true, positionTicks: 100 * SECOND });
        expect(await playNative({ positionTicks: 40 * SECOND })).toEqual({ hasEnded: false, positionTicks: 40 * SECOND });
        expect(await playNative({ positionTicks: 0 })).toEqual({ hasEnded: false, positionTicks: 0 });
    });

    it.each([
        [ 'it played nothing', null ],
        [ 'it broke, which the playback manager hides', undefined ],
        [ 'it failed after it had found the title', { positionTicks: 20 * SECOND } ]
    ])('should go back to the menu if the player of a native app says that %s', async (_reason, result) => {
        expect(await playNative(result)).toEqual({ hasEnded: false, positionTicks: 20 * SECOND });
    });

    it('should not wait for a title that never started because another player is still there', async () => {
        expect(await play(() => undefined)).toEqual({ hasEnded: false, positionTicks: 20 * SECOND });
    });

    it('should not take the end of what played before for the title\'s', async () => {
        const result = await play(() => {
            stop(5, item);
            start();
            stop(40);
        });

        expect(result?.positionTicks).toBe(40 * SECOND);
    });

    it('should not go back to the menu if something else follows', async () => {
        const result = await play(() => {
            start();
            stop(99, { Id: 'other' });
        });

        expect(result).toBeNull();
    });

    it('should not go back to the menu once videos play on another device', async () => {
        const remotePlayer = { isLocalPlayer: false };
        const moved = play(start);
        await Promise.resolve();
        vi.mocked(playbackManager.getCurrentPlayer).mockReturnValue(remotePlayer);
        stop(40);
        expect(await moved).toBeNull();

        // A player that fails then sends no event, but nobody may wait for one forever.
        vi.mocked(playbackManager.play).mockResolvedValue(undefined);
        expect(await playDiscTitle(item, title)).toBeNull();
    });

    it('should not go back to the menu from another page', async () => {
        const result = await play(() => {
            start();
            history.location.search = '?id=other';
            stop(40);
        });
        expect(result).toBeNull();
    });

    it('should not go back to the menu once the viewer is in a SyncPlay group', async () => {
        const result = await play(() => {
            start();
            isSyncPlayEnabled.mockReturnValue(true);
            stop(40);
        });
        expect(result).toBeNull();
    });

    it('should go back to a page that shows the disc as another version of an item', async () => {
        history.location.search = '?id=item';
        const result = await play(() => {
            start();
            stop(40);
        });
        expect(result?.positionTicks).toBe(40 * SECOND);
    });

    it('should fill the screen again before the page is back', async () => {
        const onReturn = vi.fn();
        const result = play(() => {
            expect(shell.enableFullscreen).not.toHaveBeenCalled();
            history.location.pathname = '/video';
            start();
            stop(40);
        }).then(onReturn);

        await new Promise(resolve => {
            setTimeout(resolve, 20);
        });
        expect(shell.enableFullscreen).toHaveBeenCalledTimes(1);
        expect(onReturn).not.toHaveBeenCalled();

        history.location.pathname = '/details';
        document.dispatchEvent(new CustomEvent('viewshow'));
        await result;
        expect(onReturn).toHaveBeenCalledWith({ hasEnded: false, positionTicks: 40 * SECOND });
    });

    it('should wait until the error message is closed', async () => {
        const dialog = document.createElement('div');
        dialog.className = 'dialog opened';
        const onReturn = vi.fn();
        const result = play(() => {
            Events.trigger(playbackManager, PlaybackManagerEvent.PlaybackCancelled);
            document.body.append(dialog);
        }, false).then(onReturn);

        await new Promise(resolve => {
            setTimeout(resolve, 20);
        });
        expect(onReturn).not.toHaveBeenCalled();

        dialog.classList.remove('opened');
        dialog.dispatchEvent(new CustomEvent('close'));
        await result;
        expect(onReturn).toHaveBeenCalled();
    });

    it('should stop listening after the title', async () => {
        await play(() => {
            start();
            stop(40);
        });
        vi.mocked(playbackManager.play).mockRejectedValue(new Error('nothing to play'));
        await expect(playDiscTitle(item, title)).rejects.toThrow('nothing to play');

        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- this is where the events keep them
        const callbacks = Object.values((playbackManager as any)._callbacks as Record<string, unknown[]>);
        expect(callbacks.flat()).toEqual([]);
    });
});
