import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PlaybackManagerEvent } from 'apps/legacy/features/playback/constants/playbackManagerEvent';
import { playbackManager } from 'components/playback/playbackmanager';
import Events from 'utils/events';

import { playDiscTitle } from './discTitle';

vi.mock('RootAppRouter', () => ({ history: { location: { pathname: '/details', search: '?id=disc' } } }));
vi.mock('components/playback/playbackmanager', () => ({ playbackManager: { play: vi.fn(), getCurrentPlayer: vi.fn() } }));
vi.mock('components/router/appRouter', () => ({ appRouter: { ready: () => Promise.resolve() } }));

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
        vi.mocked(playbackManager.getCurrentPlayer).mockReturnValue(isPlaying ? {} : null);
        return playDiscTitle(item, title);
    };

    beforeEach(() => {
        document.body.innerHTML = '';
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
