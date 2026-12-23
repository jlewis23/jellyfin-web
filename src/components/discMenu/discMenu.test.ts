import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { AxiosError, type AxiosResponse } from 'axios';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { isBlurayMenuSupported } from 'components/blurayMenu/blurayMenu';
import { playbackManager } from 'components/playback/playbackmanager';
import { setThemeMediaAllowed } from 'components/themeMediaPlayer';
import toast from 'components/toast/toast';
import shell from 'scripts/shell';

import { hasDiscMenu, returnToDiscMenu, showDiscMenu } from './discMenu';
import { getRemotePlayer, isInSyncPlayGroup, markPlace } from './viewer';

const { openMenu, runMenu, closeMenu, request, remotes, openRemote } = vi.hoisted(() => ({
    openMenu: vi.fn(),
    runMenu: vi.fn(),
    closeMenu: vi.fn(),
    request: vi.fn(),
    remotes: [] as { end: () => void, followTitle: Mock, isActive: boolean }[],
    openRemote: vi.fn()
}));

vi.mock('components/blurayMenu/blurayMenu', () => ({
    BlurayMenuPlayer: class {
        open = openMenu;
        run = runMenu;
        close = closeMenu;
    },
    isBlurayMenuSupported: vi.fn()
}));
vi.mock('components/dvdMenu/dvdMenu', () => ({
    DvdMenuPlayer: class {
        open = openMenu;
        run = runMenu;
        close = closeMenu;
    }
}));
vi.mock('components/playback/playbackmanager', () => ({ playbackManager: { stop: vi.fn() } }));
vi.mock('components/themeMediaPlayer', () => ({ setThemeMediaAllowed: vi.fn() }));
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
vi.mock('./viewer', () => ({ getRemotePlayer: vi.fn(), isInSyncPlayGroup: vi.fn(), markPlace: vi.fn() }));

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
        vi.mocked(isInSyncPlayGroup).mockReturnValue(false);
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

    it('should not be so in a SyncPlay group', async () => {
        vi.mocked(isInSyncPlayGroup).mockReturnValue(true);
        expect(await hasDiscMenu(dvd)).toBe(false);
        expect(await hasDiscMenu(bluray)).toBe(false);

        setRemotePlayer(true);
        expect(await hasDiscMenu(dvd)).toBe(false);
    });
});

describe('showDiscMenu', () => {
    const disc = { Id: 'disc', IsoType: 'BluRay' } as BaseItemDto;
    const otherDisc = { Id: 'other', IsoType: 'Dvd' } as BaseItemDto;
    const createError = (status: number) => new AxiosError('failed', undefined, undefined, undefined, { status } as AxiosResponse);

    /** Lets the server take its time to open a disc. */
    const openSlowly = () => {
        let finish: () => void;
        openMenu.mockReturnValueOnce(new Promise<void>(resolve => {
            finish = resolve;
        }));
        return () => finish();
    };

    /** Records what happens to the rest of the app, and when. */
    const recordSteps = () => {
        const steps: string[] = [];
        const record = (mock: unknown, step: (value?: unknown) => string) => {
            vi.mocked(mock as (value?: unknown) => void).mockImplementation(value => {
                steps.push(step(value));
            });
        };
        record(openMenu, () => 'open');
        record(runMenu, () => 'run');
        record(closeMenu, () => 'close');
        record(shell.enableFullscreen, () => 'fullscreen');
        record(shell.disableFullscreen, () => 'normal');
        record(setThemeMediaAllowed, isAllowed => isAllowed ? 'theme songs' : 'no theme songs');
        record(playbackManager.stop, () => 'no music');
        return steps;
    };

    beforeEach(() => {
        for (const mock of [
            openMenu, runMenu, closeMenu, openRemote, toast,
            shell.enableFullscreen, shell.disableFullscreen, setThemeMediaAllowed, playbackManager.stop
        ]) {
            vi.mocked(mock).mockReset();
        }
        remotes.length = 0;
        vi.mocked(getRemotePlayer).mockReturnValue(undefined);
        vi.mocked(markPlace).mockReset().mockReturnValue(() => false);
    });

    it.each([
        [ createError(503), 'DiscMenuServerBusy' ],
        [ createError(404), 'ErrorDefault' ],
        [ new Error('failed'), 'ErrorDefault' ]
    ])('should tell why the menu can\'t open', async (error, text) => {
        openMenu.mockRejectedValue(error);
        await showDiscMenu(disc);

        expect(toast).toHaveBeenCalledWith(text);
        expect(runMenu).not.toHaveBeenCalled();
        expect(shell.enableFullscreen).not.toHaveBeenCalled();
    });

    it('should open one menu at a time, also after a failure', async () => {
        runMenu.mockRejectedValueOnce(new Error('failed'));
        await showDiscMenu(disc);

        let close: () => void;
        runMenu.mockReturnValue(new Promise<void>(resolve => {
            close = resolve;
        }));
        const shown = showDiscMenu(disc);
        await showDiscMenu(disc);
        expect(runMenu).toHaveBeenCalledTimes(2);

        close!();
        await shown;
        await showDiscMenu(disc);
        expect(runMenu).toHaveBeenCalledTimes(3);
    });

    it.each([ disc, otherDisc ])('should fill the screen and end all music for as long as the menu is open', async item => {
        const steps = recordSteps();
        await showDiscMenu(item);

        expect(steps).toEqual([ 'open', 'fullscreen', 'no theme songs', 'no music', 'run', 'theme songs', 'normal', 'close' ]);
    });

    it('should leave everything as it was after a failure', async () => {
        const steps = recordSteps();
        runMenu.mockRejectedValue(new Error('failed'));
        await showDiscMenu(disc);

        expect(steps.slice(-3)).toEqual([ 'theme songs', 'normal', 'close' ]);
        expect(toast).toHaveBeenCalledTimes(1);
    });

    it('should not show a menu that opens after the viewer has moved on', async () => {
        const steps = recordSteps();
        let hasMovedOn = false;
        vi.mocked(markPlace).mockReturnValue(() => hasMovedOn);
        const finish = openSlowly();
        const shown = showDiscMenu(disc);
        hasMovedOn = true;
        finish();
        await shown;

        expect(steps).toEqual([ 'close' ]);
        expect(toast).not.toHaveBeenCalled();
    });

    it('should open another disc while one that the viewer has left still takes its time', async () => {
        vi.mocked(markPlace).mockReturnValueOnce(() => true);
        const finish = openSlowly();
        const left = showDiscMenu(disc);

        let closeOther: () => void;
        runMenu.mockReturnValue(new Promise<void>(resolve => {
            closeOther = resolve;
        }));
        const shown = showDiscMenu(otherDisc);
        finish();
        await left;
        expect(runMenu).toHaveBeenCalledTimes(1);

        // This one is still open.
        await showDiscMenu(otherDisc);
        expect(openMenu).toHaveBeenCalledTimes(2);
        closeOther!();
        await shown;
    });

    it('should show the menu on the active device only', async () => {
        const player = {};
        vi.mocked(getRemotePlayer).mockReturnValue(player);
        await showDiscMenu(disc);

        expect(remotes).toEqual([ expect.objectContaining({ item: disc, player }) ]);
        expect(openRemote).toHaveBeenCalledTimes(1);
        expect(runMenu).not.toHaveBeenCalled();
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
    const disc = { Id: 'disc' } as BaseItemDto;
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
