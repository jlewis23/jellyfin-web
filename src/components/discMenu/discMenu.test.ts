import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { AxiosError, type AxiosResponse } from 'axios';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { isBlurayMenuSupported } from 'components/blurayMenu/blurayMenu';
import toast from 'components/toast/toast';
import shell from 'scripts/shell';

import { hasDiscMenu, returnToDiscMenu, showDiscMenu } from './discMenu';
import { getRemotePlayer } from './discTitle';

const { run, request, remotes, openRemote } = vi.hoisted(() => ({
    run: vi.fn(),
    request: vi.fn(),
    remotes: [] as { end: () => void, followTitle: Mock, isActive: boolean }[],
    openRemote: vi.fn()
}));

vi.mock('components/blurayMenu/blurayMenu', () => ({
    BlurayMenuPlayer: class {
        run = run;
    },
    isBlurayMenuSupported: vi.fn()
}));
vi.mock('components/dvdMenu/dvdMenu', () => ({
    DvdMenuPlayer: class {
        run = run;
    }
}));
vi.mock('components/toast/toast', () => ({ default: vi.fn() }));
vi.mock('lib/globalize', () => ({ default: { translate: (key: string) => key } }));
vi.mock('lib/jellyfin-apiclient', () => ({
    ServerConnections: { getApi: () => ({ axiosInstance: { request }, getUri: (path: string) => path }) }
}));
vi.mock('scripts/shell', () => ({ default: { enableFullscreen: vi.fn(), disableFullscreen: vi.fn() } }));
vi.mock('./discMenuRemote', () => ({
    DiscMenuRemote: class {
        open = openRemote;
        end = vi.fn();
        followTitle = vi.fn();
        isActive = true;

        constructor(readonly item: unknown, readonly player: unknown) {
            remotes.push(this);
        }
    }
}));
vi.mock('./discTitle', () => ({ getRemotePlayer: vi.fn() }));

describe('hasDiscMenu', () => {
    const dvd = { VideoType: 'Iso', IsoType: 'Dvd' } as BaseItemDto;
    const bluray = { VideoType: 'Iso', IsoType: 'BluRay' } as BaseItemDto;

    const setRemotePlayer = (canShowDiscMenu?: boolean) => {
        vi.mocked(getRemotePlayer).mockReturnValue(
            canShowDiscMenu === undefined ? {} : { canShowDiscMenu: () => Promise.resolve(canShowDiscMenu) }
        );
    };

    beforeEach(() => {
        vi.mocked(getRemotePlayer).mockReturnValue(undefined);
        vi.mocked(isBlurayMenuSupported).mockReturnValue(true);
        request.mockReset().mockResolvedValue({ data: true });
    });

    it('should be so for images of discs only', async () => {
        expect(await hasDiscMenu(dvd)).toBe(true);
        expect(await hasDiscMenu(bluray)).toBe(true);
        expect(await hasDiscMenu({ VideoType: 'Iso' })).toBe(false);
        expect(await hasDiscMenu({ VideoType: 'VideoFile' })).toBe(false);
    });

    it('should depend on the server for Blu-rays', async () => {
        request.mockResolvedValue({ data: false });
        expect(await hasDiscMenu(bluray)).toBe(false);
        request.mockRejectedValue(new Error('unknown path'));
        expect(await hasDiscMenu(bluray)).toBe(false);
        expect(await hasDiscMenu(dvd)).toBe(true);
    });

    it('should depend on this browser for Blu-rays', async () => {
        vi.mocked(isBlurayMenuSupported).mockReturnValue(false);
        expect(await hasDiscMenu(bluray)).toBe(false);
        expect(await hasDiscMenu(dvd)).toBe(true);
    });

    it.each([
        [ 'doesn\'t know about them', undefined ],
        [ 'can\'t show them', false ]
    ])('should not be so while a device is active that %s', async (_reason, canShowDiscMenu) => {
        setRemotePlayer(canShowDiscMenu);
        expect(await hasDiscMenu(dvd)).toBe(false);
        expect(await hasDiscMenu(bluray)).toBe(false);
        expect(request).not.toHaveBeenCalled();
    });

    it('should not depend on this browser if another device shows the menu', async () => {
        setRemotePlayer(true);
        vi.mocked(isBlurayMenuSupported).mockReturnValue(false);
        expect(await hasDiscMenu(dvd)).toBe(true);
        expect(await hasDiscMenu(bluray)).toBe(true);

        request.mockResolvedValue({ data: false });
        expect(await hasDiscMenu(bluray)).toBe(false);
    });
});

describe('showDiscMenu', () => {
    const disc = { IsoType: 'BluRay' } as BaseItemDto;
    const createError = (status: number) => new AxiosError('failed', undefined, undefined, undefined, { status } as AxiosResponse);

    beforeEach(() => {
        run.mockReset();
        openRemote.mockReset();
        remotes.length = 0;
        vi.mocked(getRemotePlayer).mockReturnValue(undefined);
        vi.mocked(toast).mockReset();
        vi.mocked(shell.enableFullscreen).mockReset();
        vi.mocked(shell.disableFullscreen).mockReset();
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

    it('should fill the screen for as long as the menu is open', async () => {
        const steps: string[] = [];
        vi.mocked(shell.enableFullscreen).mockImplementation(() => {
            steps.push('fullscreen');
        });
        vi.mocked(shell.disableFullscreen).mockImplementation(() => {
            steps.push('normal');
        });
        run.mockImplementation(async () => {
            steps.push('open');
            await Promise.resolve();
            steps.push('closed');
        });
        await showDiscMenu(disc);

        expect(steps).toEqual([ 'fullscreen', 'open', 'closed', 'normal' ]);
    });

    it('should leave fullscreen after a failure', async () => {
        run.mockRejectedValue(new Error('failed'));
        await showDiscMenu(disc);
        expect(shell.disableFullscreen).toHaveBeenCalledTimes(1);
    });

    it('should show the menu on the active device only', async () => {
        const player = {};
        vi.mocked(getRemotePlayer).mockReturnValue(player);
        await showDiscMenu(disc);

        expect(remotes).toEqual([ expect.objectContaining({ item: disc, player }) ]);
        expect(openRemote).toHaveBeenCalledTimes(1);
        expect(run).not.toHaveBeenCalled();
        expect(shell.enableFullscreen).not.toHaveBeenCalled();
    });

    it('should put away the remote of a menu that a new one replaces', async () => {
        vi.mocked(getRemotePlayer).mockReturnValue({});
        await showDiscMenu(disc);
        expect(remotes[0].end).not.toHaveBeenCalled();

        await showDiscMenu(disc);
        expect(remotes).toHaveLength(2);
        expect(remotes[0].end).toHaveBeenCalledTimes(1);
        expect(remotes[1].end).not.toHaveBeenCalled();
    });

    it('should tell that another device can\'t open the menu', async () => {
        vi.mocked(getRemotePlayer).mockReturnValue({});
        openRemote.mockRejectedValue(new Error('no answer'));
        await showDiscMenu(disc);
        expect(toast).toHaveBeenCalledWith('ErrorDefault');
    });
});

describe('returnToDiscMenu', () => {
    const disc = {} as BaseItemDto;
    const player = { stop: vi.fn() };

    beforeEach(async () => {
        openRemote.mockReset();
        remotes.length = 0;
        player.stop.mockReset();
        vi.mocked(getRemotePlayer).mockReturnValue(player);
        await showDiscMenu(disc);
    });

    it('should stop the title that the remote waits for', () => {
        returnToDiscMenu(disc);
        expect(player.stop).toHaveBeenCalledTimes(1);
        expect(remotes).toHaveLength(1);
        expect(remotes[0].followTitle).not.toHaveBeenCalled();
    });

    it('should wait for the menu before it stops a title that something else has started', () => {
        remotes[0].isActive = false;
        returnToDiscMenu(disc);
        expect(remotes).toEqual([ remotes[0], expect.objectContaining({ item: disc, player }) ]);

        const { followTitle } = remotes[1];
        expect(followTitle).toHaveBeenCalledTimes(1);
        expect(player.stop).toHaveBeenCalledTimes(1);
        expect(followTitle.mock.invocationCallOrder[0]).toBeLessThan(player.stop.mock.invocationCallOrder[0]);
    });

    it('should do nothing without another device', () => {
        vi.mocked(getRemotePlayer).mockReturnValue(undefined);
        returnToDiscMenu(disc);
        expect(player.stop).not.toHaveBeenCalled();
    });
});
