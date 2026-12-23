/* eslint-disable compat/compat -- isBlurayMenuSupported checks for these */
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { playDiscTitle } from 'components/discMenu/discTitle';

import { BlurayMenuPlayer } from './blurayMenu';

const { ajax } = vi.hoisted(() => ({ ajax: vi.fn() }));

vi.mock('components/dialogHelper/dialogHelper', () => ({
    default: {
        createDialog: () => document.createElement('div'),
        open: (dlg: HTMLElement) => new Promise(resolve => {
            dlg.addEventListener('close', resolve);
        }),
        close: (dlg: HTMLElement) => dlg.dispatchEvent(new CustomEvent('close'))
    }
}));
vi.mock('components/discMenu/discTitle', () => ({ playDiscTitle: vi.fn() }));
vi.mock('components/loading/loading', () => ({ default: { show: vi.fn(), hide: vi.fn() } }));
vi.mock('components/toast/toast', () => ({ default: vi.fn() }));
vi.mock('elements/emby-button/paper-icon-button-light', () => ({}));
vi.mock('lib/globalize', () => ({ default: { translate: (key: string) => key } }));
vi.mock('lib/jellyfin-apiclient', () => ({
    ServerConnections: {
        getApiClient: () => ({ ajax, getUrl: (path: string) => path, setRequestHeaders: () => undefined })
    }
}));
vi.mock('scripts/inputManager', () => ({ default: { on: vi.fn(), off: vi.fn() } }));
vi.mock('./blurayMenuBackground', () => ({
    BlurayMenuBackground: class {
        play = () => Promise.resolve();
        stop = () => undefined;
    }
}));

describe('BlurayMenuPlayer', () => {
    const movie = { MediaSourceId: 'movie', IsTitle: true };
    const menu = { MediaSourceId: 'menu', IsTitle: false };

    /** Runs a disc that shows these videos: first some at once, and then more whenever a title ends or is left. */
    const run = async (...steps: { MediaSourceId: string, IsTitle: boolean }[][]) => {
        let controller: ReadableStreamDefaultController<Uint8Array>;
        const show = () => {
            for (const video of steps.shift() ?? []) {
                const content = new TextEncoder().encode(JSON.stringify(video));
                const header = new Uint8Array(5);
                header[0] = 'V'.charCodeAt(0);
                new DataView(header.buffer).setUint32(1, content.length, true);
                controller.enqueue(new Uint8Array([ ...header, ...content ]));
            }
        };

        const body = new ReadableStream<Uint8Array>({
            start: c => {
                controller = c;
                show();
            }
        });
        vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, body }));
        ajax.mockImplementation(({ url }: { url: string }) => {
            if (url.endsWith('/Menu') || url.endsWith('/TitleEnded')) {
                show();
            }
            return Promise.resolve({ SessionId: 'session' });
        });

        await new BlurayMenuPlayer({ Id: 'item' } as BaseItemDto).run();
        vi.unstubAllGlobals();
    };

    beforeEach(() => {
        vi.mocked(playDiscTitle).mockReset();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    });

    it('should stop if the viewer leaves a title of a disc without a menu', async () => {
        vi.mocked(playDiscTitle).mockResolvedValue({ hasEnded: false, positionTicks: 5 });
        await run([ movie ], [ movie ]);

        expect(playDiscTitle).toHaveBeenCalledTimes(1);
        expect(ajax).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'DELETE' }));
    });

    it('should play a title again if its menu showed in between', async () => {
        vi.mocked(playDiscTitle)
            .mockResolvedValueOnce({ hasEnded: false, positionTicks: 5 })
            .mockResolvedValueOnce(null);
        await run([ menu, movie ], [ menu, movie ]);

        expect(playDiscTitle).toHaveBeenCalledTimes(2);
    });

    it('should play a title that the disc repeats after its end', async () => {
        vi.mocked(playDiscTitle)
            .mockResolvedValueOnce({ hasEnded: true, positionTicks: 9 })
            .mockResolvedValueOnce(null);
        await run([ movie ], [ movie ]);

        expect(playDiscTitle).toHaveBeenCalledTimes(2);
    });
});

/* eslint-enable compat/compat */
