import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { playDiscTitle } from 'components/discMenu/discTitle';
import { markPlace } from 'components/discMenu/viewer';
import toast from 'components/toast/toast';

import { DvdMenuPlayer } from './dvdMenu';

const { request, closeDialog } = vi.hoisted(() => ({ request: vi.fn(), closeDialog: vi.fn() }));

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
vi.mock('components/discMenu/discTitle', () => ({ playDiscTitle: vi.fn() }));
vi.mock('components/discMenu/viewer', () => ({ markPlace: vi.fn() }));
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
vi.mock('scripts/inputManager', () => ({
    default: {
        on: (element: HTMLElement, callback: EventListener) => element.addEventListener('command', callback),
        off: (element: HTMLElement, callback: EventListener) => element.removeEventListener('command', callback),
        notify: vi.fn()
    }
}));

/** How long a dialog takes to close. */
const CLOSING_TIME = 220;

describe('DvdMenuPlayer', () => {
    const createTitle = (source: string) => ({ SessionId: 'session', Number: 2, Type: 'Title', MediaSourceId: source });
    const stopped = { SessionId: 'session', Type: 'Stopped' };
    const button = { Left: 0, Top: 0, Width: 10, Height: 10, PressOnSelect: false, ButtonUp: 1, ButtonDown: 2, ButtonLeft: 0, ButtonRight: 0 };
    const menu = {
        SessionId: 'session',
        Number: 1,
        Type: 'Menu',
        ScreenId: '1',
        Width: 720,
        Height: 480,
        AspectRatio: 1.33,
        Buttons: [ button, button ],
        SelectedButton: 1
    };

    /** The answers to come. A function makes one later. */
    let answers: unknown[];

    /** Runs a disc that answers each request with the next of these states, as showDiscMenu does. */
    const run = async (...states: unknown[]) => {
        answers = states;
        const player = new DvdMenuPlayer({ Id: 'item' } as BaseItemDto);
        await player.open();
        await player.run();
        player.close();
    };

    /** Opens the menu and lets it run by itself. */
    const open = async (...states: unknown[]) => {
        vi.useFakeTimers();
        const onEnd = vi.fn();
        void run(...states).then(onEnd);
        await vi.advanceTimersByTimeAsync(0);
        return onEnd;
    };

    /** Waits until everything is done that takes a while, such as closing a dialog. */
    const settle = () => vi.advanceTimersByTimeAsync(1000);

    const getMenu = () => document.querySelector<HTMLElement>('.dvdMenu');
    const press = (key: string) => getMenu()!.dispatchEvent(new KeyboardEvent('keydown', { key }));
    const click = (selector: string) => getMenu()!.querySelector<HTMLElement>(selector)!.click();
    const command = (name: string) => getMenu()!.dispatchEvent(new CustomEvent('command', { detail: { command: name } }));

    const getUrls = (method: string) => request.mock.calls.map(([ config ]) => config).filter(r => r.method === method).map(r => r.url);

    beforeEach(() => {
        document.body.innerHTML = '';
        vi.mocked(playDiscTitle).mockReset();
        vi.mocked(toast).mockReset();
        vi.mocked(markPlace).mockReset().mockReturnValue(() => false);
        request.mockReset().mockImplementation(async ({ method }: { method: string }) => {
            const answer = method === 'POST' ? answers.shift() : undefined;
            return { data: typeof answer === 'function' ? await answer() : answer };
        });
        // As the real one, this tells at once that the dialog closes.
        closeDialog.mockReset().mockImplementation((dlg: HTMLElement) => {
            dlg.dispatchEvent(new CustomEvent('closing'));
            setTimeout(() => dlg.dispatchEvent(new CustomEvent('close')), CLOSING_TIME);
        });
    });

    afterEach(() => {
        vi.useRealTimers();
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

    it('should keep the keyboard after a click beside the buttons', async () => {
        await open(menu);
        press('ArrowDown');
        const selected = document.activeElement;
        expect(selected?.className).toBe('dvdMenu-button');

        getMenu()!.focus();
        expect(document.activeElement).toBe(selected);
    });

    it('should play what the disc goes on with', async () => {
        vi.mocked(playDiscTitle)
            .mockResolvedValueOnce({ hasEnded: false, positionTicks: 5 })
            .mockResolvedValueOnce({ hasEnded: true, positionTicks: 9 })
            .mockResolvedValueOnce({ hasEnded: true, positionTicks: 9 });
        await run(createTitle('trailer'), createTitle('movie'), createTitle('movie'), stopped);

        expect(playDiscTitle).toHaveBeenCalledTimes(3);
    });

    it('should play the title of a button and come back to the menu', async () => {
        vi.mocked(playDiscTitle).mockResolvedValue({ hasEnded: true, positionTicks: 9 });
        const onEnd = await open(menu, createTitle('movie'), menu);
        click('.dvdMenu-button:nth-child(2)');
        await settle();

        expect(getUrls('POST').slice(1)).toEqual([ 'DvdMenus/session/Buttons/2?number=1', 'DvdMenus/session/TitleEnded?number=2' ]);
        expect(playDiscTitle).toHaveBeenCalledTimes(1);
        expect(getMenu()).not.toBeNull();
        expect(onEnd).not.toHaveBeenCalled();
    });

    it.each([
        [ 'the keyboard', () => press('Escape') ],
        [ 'a remote control', () => command('back') ],
        [ 'the close button', () => click('.dvdMenu-close') ]
    ])('should close only once, however often the viewer asks for it with %s', async (_device, close) => {
        const onEnd = await open(menu);
        close();
        await vi.advanceTimersByTimeAsync(CLOSING_TIME / 2);
        close();
        await settle();

        // Closing a dialog twice goes back two pages.
        expect(closeDialog).toHaveBeenCalledTimes(1);
        expect(onEnd).toHaveBeenCalled();
        expect(getUrls('DELETE')).toHaveLength(1);
    });

    describe('while the answer to a button is on its way', () => {
        let answer: (state: unknown) => void;
        let fail: (err: Error) => void;
        let onEnd: () => void;

        beforeEach(async () => {
            onEnd = await open(menu, () => new Promise((resolve, reject) => {
                answer = resolve;
                fail = reject;
            }));
            click('.dvdMenu-button');
            await settle();
        });

        it('should not play a title after the viewer has closed the menu', async () => {
            press('Escape');
            answer(createTitle('movie'));
            await settle();

            expect(closeDialog).toHaveBeenCalledTimes(1);
            expect(playDiscTitle).not.toHaveBeenCalled();
            expect(onEnd).toHaveBeenCalled();
        });

        it('should not play a title after the browser\'s back button has closed the menu', async () => {
            const dlg = getMenu()!;
            dlg.dispatchEvent(new CustomEvent('closing'));
            answer(createTitle('movie'));
            await vi.advanceTimersByTimeAsync(CLOSING_TIME);
            dlg.dispatchEvent(new CustomEvent('close'));
            await settle();

            expect(closeDialog).not.toHaveBeenCalled();
            expect(playDiscTitle).not.toHaveBeenCalled();
            expect(onEnd).toHaveBeenCalled();
        });

        it('should not tell about a failure after the viewer has closed the menu', async () => {
            press('Escape');
            await settle();
            fail(new Error('the session is gone'));
            await settle();

            expect(closeDialog).toHaveBeenCalledTimes(1);
            expect(toast).not.toHaveBeenCalled();
        });

        it('should close with a message after a failure', async () => {
            fail(new Error('no connection'));
            await settle();

            expect(toast).toHaveBeenCalledExactlyOnceWith('ErrorDefault');
            expect(closeDialog).toHaveBeenCalledTimes(1);
            expect(onEnd).toHaveBeenCalled();
        });
    });

    describe('while the server can\'t be reached', () => {
        const fail = (status?: number) => () => {
            throw Object.assign(new Error('failed'), { isAxiosError: true, response: status && { status } });
        };

        beforeEach(() => {
            vi.mocked(playDiscTitle).mockResolvedValue({ hasEnded: true, positionTicks: 9 });
        });

        it('should try again after a title', async () => {
            await open(createTitle('movie'), fail(), fail(502), menu);
            await vi.advanceTimersByTimeAsync(2000);

            expect(getUrls('POST').slice(1)).toEqual(new Array(3).fill('DvdMenus/session/TitleEnded?number=2'));
            expect(getMenu()).not.toBeNull();
        });

        it('should try again after a button was pressed', async () => {
            await open(menu, fail(), createTitle('movie'), menu);
            click('.dvdMenu-button');
            await vi.advanceTimersByTimeAsync(2000);

            expect(getUrls('POST').slice(1, 3)).toEqual(new Array(2).fill('DvdMenus/session/Buttons/1?number=1'));
            expect(playDiscTitle).toHaveBeenCalledTimes(1);
            expect(toast).not.toHaveBeenCalled();
        });

        it('should give up after a while', async () => {
            await open(menu, ...new Array(40).fill(fail()));
            click('.dvdMenu-button');
            await vi.advanceTimersByTimeAsync(29000);

            expect(closeDialog).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(3000);

            expect(toast).toHaveBeenCalledExactlyOnceWith('ErrorDefault');
            expect(closeDialog).toHaveBeenCalledTimes(1);
        });

        it('should give up at once if the server has forgotten the disc', async () => {
            await open(menu, fail(404), createTitle('movie'));
            click('.dvdMenu-button');
            await settle();

            expect(closeDialog).toHaveBeenCalledTimes(1);
            expect(playDiscTitle).not.toHaveBeenCalled();
        });

        it('should stop trying when the viewer moves on', async () => {
            let hasMovedOn = false;
            vi.mocked(markPlace).mockReturnValue(() => hasMovedOn);
            const onEnd = await open(createTitle('movie'), fail(), menu);
            hasMovedOn = true;
            await settle();

            expect(getUrls('POST')).toHaveLength(2);
            expect(onEnd).toHaveBeenCalled();
            expect(getUrls('DELETE')).toHaveLength(1);
        });
    });

    it('should not open the menu again if the viewer has moved on after a title', async () => {
        let hasMovedOn = false;
        vi.mocked(markPlace).mockReturnValue(() => hasMovedOn);
        vi.mocked(playDiscTitle).mockResolvedValue({ hasEnded: true, positionTicks: 9 });
        const onEnd = await open(createTitle('movie'), () => {
            hasMovedOn = true;
            return menu;
        });
        await settle();

        expect(getMenu()).toBeNull();
        expect(onEnd).toHaveBeenCalled();
        expect(getUrls('DELETE')).toHaveLength(1);
    });
});
