import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { AxiosError, type AxiosResponse } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import toast from 'components/toast/toast';

import { showDiscMenu } from './discMenu';

const { run } = vi.hoisted(() => ({ run: vi.fn() }));

vi.mock('components/blurayMenu/blurayMenu', () => ({
    BlurayMenuPlayer: class {
        run = run;
    },
    isBlurayMenuSupported: () => true
}));
vi.mock('components/dvdMenu/dvdMenu', () => ({ DvdMenuPlayer: class {} }));
vi.mock('components/toast/toast', () => ({ default: vi.fn() }));
vi.mock('lib/globalize', () => ({ default: { translate: (key: string) => key } }));
vi.mock('lib/jellyfin-apiclient', () => ({ ServerConnections: {} }));

describe('showDiscMenu', () => {
    const disc = { IsoType: 'BluRay' } as BaseItemDto;
    const createError = (status: number) => new AxiosError('failed', undefined, undefined, undefined, { status } as AxiosResponse);

    beforeEach(() => {
        run.mockReset();
        vi.mocked(toast).mockReset();
    });

    it.each([
        [ createError(503), 'DiscMenuServerBusy' ],
        [ createError(404), 'ErrorDefault' ],
        [ new Error('failed'), 'ErrorDefault' ]
    ])('should tell why the menu can\'t open', async (error, text) => {
        run.mockRejectedValue(error);
        await showDiscMenu(disc);

        expect(toast).toHaveBeenCalledWith(text);
    });

    it('should open one menu at a time, also after a failure', async () => {
        run.mockRejectedValueOnce(new Error('failed'));
        await showDiscMenu(disc);

        let close: () => void;
        run.mockReturnValue(new Promise<void>(resolve => {
            close = resolve;
        }));
        const shown = showDiscMenu(disc);
        await showDiscMenu(disc);
        expect(run).toHaveBeenCalledTimes(2);

        close!();
        await shown;
        await showDiscMenu(disc);
        expect(run).toHaveBeenCalledTimes(3);
    });
});
