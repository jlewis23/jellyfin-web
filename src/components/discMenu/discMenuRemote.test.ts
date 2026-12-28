import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { history } from 'RootAppRouter';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlaybackManagerEvent } from 'apps/legacy/features/playback/constants/playbackManagerEvent';
import loading from 'components/loading/loading';
import { playbackManager } from 'components/playback/playbackmanager';
import toast from 'components/toast/toast';
import Events from 'utils/events';

import { DiscMenuRemote } from './discMenuRemote';
import { waitForDialogs } from './discTitle';

const { closeDialog } = vi.hoisted(() => ({ closeDialog: vi.fn() }));

vi.mock('RootAppRouter', () => ({ history: { location: { pathname: '/details', search: '?id=disc' } } }));
vi.mock('components/dialogHelper/dialogHelper', () => ({
    default: {
        createDialog: () => document.createElement('div'),
        open: (dlg: HTMLElement) => new Promise(resolve => {
            document.body.append(dlg);
            dlg.addEventListener('close', () => {
                dlg.remove();
                resolve(undefined);
            });
        }),
        close: closeDialog
    }
}));
vi.mock('components/loading/loading', () => ({ default: { show: vi.fn(), hide: vi.fn() } }));
vi.mock('components/playback/playbackmanager', () => ({
    playbackManager: { getPlayerInfo: () => ({ name: 'Google Cast', deviceName: 'TV <1>' }) }
}));
vi.mock('components/pluginManager', () => ({ pluginManager: {} }));
vi.mock('components/router/appRouter', () => ({ appRouter: { ready: () => Promise.resolve() } }));
vi.mock('components/toast/toast', () => ({ default: vi.fn() }));
vi.mock('elements/emby-button/paper-icon-button-light', () => ({}));
vi.mock('lib/globalize', () => ({ default: { translate: (key: string) => key, getCurrentLocale: () => 'de' } }));
vi.mock('scripts/inputManager', () => ({ default: { on: vi.fn(), off: vi.fn(), notify: vi.fn() } }));
vi.mock('./discTitle', () => ({ waitForDialogs: vi.fn() }));

/** How long a dialog takes to close. */
const CLOSING_TIME = 220;

describe('DiscMenuRemote', () => {
    const item = { Id: 'disc', Name: 'A & B' } as BaseItemDto;
    const player = { showDiscMenu: vi.fn(), sendCommand: vi.fn(), isPlaying: vi.fn(), stop: vi.fn() };

    /** The TV tells what it shows. */
    const change = async (state: string, error?: string) => {
        Events.trigger(player, 'discmenuchange', [{ State: state, Error: error }]);
        await vi.advanceTimersByTimeAsync(0);
    };

    const getRemote = () => document.querySelector<HTMLElement>('.discMenuRemote');
    const press = (key: string, repeat = false) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true }));

    /** Waits until everything that takes a while after a title or a closed dialog is done. */
    const settle = () => vi.advanceTimersByTimeAsync(1000);

    const countListeners = () => [ player, playbackManager ]
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- this is where the events keep them
        .flatMap(source => Object.values(((source as any)._callbacks ?? {}) as Record<string, unknown[]>))
        .flat()
        .length;

    /** Asks the TV to open the menu, which answers with this. */
    const open = async (state = 'Menu') => {
        const remote = new DiscMenuRemote(item, player);
        const opened = remote.open();
        await change(state);
        await opened;
        return remote;
    };

    beforeEach(() => {
        vi.useFakeTimers();
        document.body.innerHTML = '';
        Object.assign(history.location, { pathname: '/details', search: '?id=disc' });
        player.showDiscMenu.mockReset().mockResolvedValue(undefined);
        player.sendCommand.mockReset();
        player.isPlaying.mockReset().mockReturnValue(false);
        player.stop.mockReset();
        // As the real one, this tells at once that the dialog closes.
        closeDialog.mockReset().mockImplementation((dlg: HTMLElement) => {
            dlg.dispatchEvent(new CustomEvent('closing'));
            setTimeout(() => dlg.dispatchEvent(new CustomEvent('close')), CLOSING_TIME);
        });
        vi.mocked(waitForDialogs).mockReset().mockResolvedValue(undefined);
        vi.mocked(toast).mockReset();
        vi.mocked(loading.show).mockReset();
        vi.mocked(loading.hide).mockReset();
    });

    afterEach(async () => {
        // The remote of a test must not follow the next one.
        await change('Closed');
        await settle();
        vi.useRealTimers();
        expect(countListeners()).toBe(0);
    });

    it('should open the menu on the TV and then the remote here', async () => {
        const opened = new DiscMenuRemote(item, player).open();
        expect(player.showDiscMenu).toHaveBeenCalledWith({ items: [ item ], language: 'de' });
        expect(loading.show).toHaveBeenCalled();
        expect(getRemote()).toBeNull();

        await change('Menu');
        await opened;
        expect(loading.hide).toHaveBeenCalled();
        expect(getRemote()?.querySelector('h1')?.textContent).toBe('A & B');
        expect(getRemote()?.querySelector('.discMenuRemote-device')?.textContent?.trim()).toBe('TV <1>');
        expect(document.activeElement).toBe(getRemote());
    });

    it('should pass on the keys', async () => {
        await open();
        for (const key of [ 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter' ]) {
            press(key);
        }

        expect(player.sendCommand.mock.calls.flat()).toEqual([
            { Name: 'MoveUp' }, { Name: 'MoveDown' }, { Name: 'MoveLeft' }, { Name: 'MoveRight' }, { Name: 'Select' }
        ]);
    });

    it('should not send more keys than the TV can take while one is held down', async () => {
        await open();
        press('ArrowDown');
        for (let i = 0; i < 30; i++) {
            await vi.advanceTimersByTimeAsync(33);
            press('ArrowDown', true);
        }
        expect(player.sendCommand.mock.calls.length).toBeGreaterThan(2);
        expect(player.sendCommand.mock.calls.length).toBeLessThan(6);

        // Those that the viewer presses one after the other all count.
        player.sendCommand.mockReset();
        press('ArrowDown');
        press('ArrowDown');
        expect(player.sendCommand).toHaveBeenCalledTimes(2);
    });

    it('should make room for a title and come back after it', async () => {
        await open();
        await change('Title');
        await settle();
        expect(getRemote()).toBeNull();

        await change('Menu');
        await settle();
        expect(getRemote()).not.toBeNull();
        expect(player.stop).not.toHaveBeenCalled();
    });

    it('should also follow a disc that starts with a title', async () => {
        await open('Title');
        expect(getRemote()).toBeNull();

        await change('Menu');
        await settle();
        expect(getRemote()).not.toBeNull();
    });

    it('should wait for the menu after a title that it hasn\'t started', async () => {
        new DiscMenuRemote(item, player).followTitle();
        await settle();
        expect(getRemote()).toBeNull();
        expect(player.showDiscMenu).not.toHaveBeenCalled();

        await change('Menu');
        await settle();
        expect(getRemote()?.querySelector('h1')?.textContent).toBe('A & B');
    });

    it('should be active for as long as the TV shows something of the disc', async () => {
        const remote = await open();
        await change('Title');
        expect(remote.isActive).toBe(true);

        await change('Closed');
        expect(remote.isActive).toBe(false);
    });

    it('should close the menu on the TV with the remote', async () => {
        await open();
        press('Escape');
        press('Enter');
        await settle();
        expect(getRemote()).toBeNull();
        expect(player.stop).toHaveBeenCalledTimes(1);
        expect(player.sendCommand).not.toHaveBeenCalled();
    });

    it('should not stop a title that starts while the viewer closes the remote', async () => {
        await open();
        press('Escape');
        await change('Title');
        await settle();
        expect(player.stop).not.toHaveBeenCalled();
        // Closing a dialog twice would go back two pages.
        expect(closeDialog).toHaveBeenCalledTimes(1);

        await change('Menu');
        await settle();
        expect(getRemote()).not.toBeNull();
    });

    it('should come back if the title is over before the remote has closed', async () => {
        await open();
        await change('Title');
        await change('Menu');
        await settle();
        expect(getRemote()).not.toBeNull();
        expect(player.stop).not.toHaveBeenCalled();
    });

    it('should close when the menu closes on the TV', async () => {
        await open();
        await change('Closed');
        await settle();
        expect(getRemote()).toBeNull();
        expect(player.stop).not.toHaveBeenCalled();

        // Another device has opened this one.
        await change('Menu');
        await settle();
        expect(getRemote()).toBeNull();
    });

    it.each([ 'Menu', 'Title' ])('should end when the TV is gone during a %s', async state => {
        await open(state);
        Events.trigger(playbackManager, PlaybackManagerEvent.PlayerChange, [ null, null, player ]);
        await settle();
        expect(getRemote()).toBeNull();
        // There is no connection anymore that could take it.
        expect(player.stop).not.toHaveBeenCalled();

        await change('Menu');
        await settle();
        expect(getRemote()).toBeNull();
    });

    it('should stay if the same player becomes active again', async () => {
        await open();
        Events.trigger(playbackManager, PlaybackManagerEvent.PlayerChange, [ player, null, null ]);
        await settle();
        expect(getRemote()).not.toBeNull();
    });

    it('should end when a new menu replaces its own', async () => {
        const remote = await open('Title');
        remote.end();
        await change('Menu');
        await settle();
        expect(getRemote()).toBeNull();
        expect(player.stop).not.toHaveBeenCalled();
    });

    it('should ignore a late answer that no menu is open', async () => {
        const opened = new DiscMenuRemote(item, player).open();
        await change('Closed');
        await settle();
        await change('Menu');
        await opened;
        expect(getRemote()).not.toBeNull();
        expect(toast).not.toHaveBeenCalled();
    });

    it.each([
        [ 'Busy', 'DiscMenuServerBusy' ],
        [ 'Failed', 'ErrorDefault' ]
    ])('should tell why the menu can\'t open: %s', async (error, text) => {
        const opened = new DiscMenuRemote(item, player).open();
        await change('Closed', error);
        await opened;
        await settle();
        expect(toast).toHaveBeenCalledTimes(1);
        expect(toast).toHaveBeenCalledWith(text);
        expect(getRemote()).toBeNull();
    });

    it('should stay open if the menu goes on after an error', async () => {
        await open();
        await change('Menu', 'Failed');
        await settle();
        expect(toast).toHaveBeenCalledWith('ErrorDefault');
        expect(getRemote()).not.toBeNull();
    });

    it('should give up on a TV that doesn\'t answer', async () => {
        const failed = expect(new DiscMenuRemote(item, player).open()).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(30000);
        await failed;
        expect(loading.hide).toHaveBeenCalled();
        // Otherwise the menu could still open later, without a remote.
        expect(player.stop).toHaveBeenCalledTimes(1);

        await change('Menu');
        await settle();
        expect(getRemote()).toBeNull();
    });

    it('should fail if the TV can\'t be asked', async () => {
        player.showDiscMenu.mockRejectedValue(new Error('no session'));
        const remote = new DiscMenuRemote(item, player);
        await expect(remote.open()).rejects.toThrow('no session');
        expect(loading.hide).toHaveBeenCalled();
        expect(player.stop).not.toHaveBeenCalled();
        expect(remote.isActive).toBe(false);
    });

    describe('after a title', () => {
        beforeEach(async () => {
            await open('Title');
            // The viewer has opened the page that controls the playback. That goes back when the title stops.
            player.isPlaying.mockReturnValue(true);
            Object.assign(history.location, { pathname: '/queue', search: '' });
            document.dispatchEvent(new CustomEvent('viewshow'));
        });

        it('should wait until the page has gone back', async () => {
            await change('Menu');
            await settle();
            expect(getRemote()).toBeNull();

            player.isPlaying.mockReturnValue(false);
            Object.assign(history.location, { pathname: '/home', search: '' });
            await vi.advanceTimersByTimeAsync(500);
            expect(getRemote()).toBeNull();

            document.dispatchEvent(new CustomEvent('viewshow'));
            await vi.advanceTimersByTimeAsync(100);
            expect(getRemote()).not.toBeNull();
        });

        it('should not wait forever for the page', async () => {
            await change('Menu');
            await vi.advanceTimersByTimeAsync(4000);
            expect(getRemote()).not.toBeNull();
        });

        it('should wait until the message about a broken title is closed', async () => {
            let closeMessage: () => void;
            vi.mocked(waitForDialogs).mockReturnValue(new Promise(resolve => {
                closeMessage = resolve;
            }));
            player.isPlaying.mockReturnValue(false);
            await change('Menu');
            // The player opens it a moment after the menu is back.
            await vi.advanceTimersByTimeAsync(300);
            expect(waitForDialogs).not.toHaveBeenCalled();
            await settle();
            expect(waitForDialogs).toHaveBeenCalled();
            expect(getRemote()).toBeNull();

            closeMessage!();
            await vi.advanceTimersByTimeAsync(0);
            expect(getRemote()).not.toBeNull();
        });

        it('should not open anymore if the menu has closed in the meantime', async () => {
            await change('Menu');
            await change('Closed');
            await vi.advanceTimersByTimeAsync(10000);
            expect(getRemote()).toBeNull();
        });
    });
});
