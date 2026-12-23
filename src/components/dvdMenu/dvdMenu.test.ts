import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { playDiscTitle } from 'components/discMenu/discTitle';

import { DvdMenuPlayer } from './dvdMenu';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock('components/dialogHelper/dialogHelper', () => ({ default: {} }));
vi.mock('components/discMenu/discTitle', () => ({ playDiscTitle: vi.fn() }));
vi.mock('components/loading/loading', () => ({ default: { show: vi.fn(), hide: vi.fn() } }));
vi.mock('components/toast/toast', () => ({ default: vi.fn() }));
vi.mock('elements/emby-button/paper-icon-button-light', () => ({}));
vi.mock('lib/globalize', () => ({ default: { translate: (key: string) => key, getCurrentLocale: () => 'de' } }));
vi.mock('lib/jellyfin-apiclient', () => ({
    ServerConnections: {
        getApi: () => ({
            axiosInstance: { request },
            getUri: (path: string, params?: Record<string, string>) => `${path}?${new URLSearchParams(params)}`
        })
    }
}));
vi.mock('scripts/inputManager', () => ({ default: {} }));

describe('DvdMenuPlayer', () => {
    const createTitle = (source: string) => ({ SessionId: 'session', Type: 'Title', MediaSourceId: source });
    const stopped = { SessionId: 'session', Type: 'Stopped' };

    /** Runs a disc that answers each request with the next of these states. */
    const run = async (...states: unknown[]) => {
        request.mockImplementation(({ method }: { method: string }) => (
            Promise.resolve({ data: method === 'POST' ? states.shift() : undefined })
        ));
        await new DvdMenuPlayer({ Id: 'item' } as BaseItemDto).run();
    };

    beforeEach(() => {
        vi.mocked(playDiscTitle).mockReset();
    });

    it('should stop if the viewer leaves a title of a disc without a menu', async () => {
        vi.mocked(playDiscTitle).mockResolvedValue({ hasEnded: false, positionTicks: 5 });
        await run(createTitle('movie'), createTitle('movie'));

        expect(playDiscTitle).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'DELETE' }));
    });

    it('should tell the disc the viewer\'s language', async () => {
        await run(stopped);

        expect(request).toHaveBeenCalledWith(expect.objectContaining({ url: 'Videos/item/DvdMenu?skipToMenu=true&language=de' }));
    });

    it('should play what the disc goes on with', async () => {
        vi.mocked(playDiscTitle)
            .mockResolvedValueOnce({ hasEnded: false, positionTicks: 5 })
            .mockResolvedValueOnce({ hasEnded: true, positionTicks: 9 })
            .mockResolvedValueOnce({ hasEnded: true, positionTicks: 9 });
        await run(createTitle('trailer'), createTitle('movie'), createTitle('movie'), stopped);

        expect(playDiscTitle).toHaveBeenCalledTimes(3);
    });
});
