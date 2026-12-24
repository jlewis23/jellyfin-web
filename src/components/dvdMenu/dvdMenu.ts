import type { Api } from '@jellyfin/sdk';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { isAxiosError } from 'axios';

import { getItemApi, sendRequest } from 'components/discMenu/discMenuApi';
import { playDiscTitle } from 'components/discMenu/discTitle';
import { MenuDialog } from 'components/discMenu/menuDialog';
import { markPlace } from 'components/discMenu/viewer';
import loading from 'components/loading/loading';
import toast from 'components/toast/toast';
import globalize from 'lib/globalize';
import inputManager from 'scripts/inputManager';

import { type DvdMenuDirection, type DvdMenuState, getNextButton } from './dvdMenuState';

import 'elements/emby-button/paper-icon-button-light';
import './dvdMenu.scss';

/** How long to show a button as pressed, in milliseconds. */
const PRESS_TIME = 200;

/** How long to try to reach the server again, in milliseconds. */
const RECONNECT_TIME = 30_000;
const RECONNECT_INTERVAL = 1000;

const wait = (time: number) => new Promise(resolve => {
    setTimeout(resolve, time);
});

/** Checks whether a request failed because the server couldn't be reached. A proxy may say so in its place. */
const isUnreachable = (err: unknown) => isAxiosError(err) && (!err.response || err.response.status > 501);

const DIRECTION_KEYS: Record<string, DvdMenuDirection> = {
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right'
};

/** Shows the menus of a DVD image and plays the titles they lead to. The server runs the disc. */
export class DvdMenuPlayer {
    private readonly item: BaseItemDto;
    private readonly api: Api;
    private sessionId?: string;
    /** What the disc shows first. */
    private firstState?: DvdMenuState;

    constructor(item: BaseItemDto) {
        this.item = item;
        this.api = getItemApi(item);
    }

    /** Asks the server to open the disc. */
    async open() {
        this.firstState = await this.load(() => this.post(`Videos/${this.item.Id}/DvdMenu`, {
            skipToMenu: true,
            language: globalize.getCurrentLocale()
        }));
    }

    /** Shows what is on the disc, until the viewer closes a menu or moves on to something else. */
    async run() {
        const hasMovedOn = markPlace();
        let state: DvdMenuState | null | undefined = this.firstState;
        // The viewer can also leave while the server works out what comes after a title.
        while (state && state.Type !== 'Stopped' && !hasMovedOn()) {
            state = state.Type === 'Menu' ? await this.showMenu(state) : await this.playTitle(state, hasMovedOn);
        }
    }

    /** Tells the server that the disc isn't needed anymore. */
    close() {
        if (this.sessionId) {
            sendRequest(this.api, 'DELETE', `DvdMenus/${this.sessionId}`).catch((err: unknown) => {
                // The server forgets old sessions by itself.
                console.debug('[dvdMenu] failed to end the session', err);
            });
        }
    }

    private async post(path: string, query?: Record<string, unknown>): Promise<DvdMenuState> {
        const state = await sendRequest<DvdMenuState>(this.api, 'POST', path, query);
        this.sessionId = state.SessionId;
        return state;
    }

    /**
     * Has the disc go on. The network may be gone for a while, for example when the device wakes up.
     * @param state What the disc shows.
     * @param path What has happened to that.
     * @param hasLeft Tells whether the viewer has stopped waiting.
     * @param query More about what has happened.
     * @returns What the disc shows next, or null if the viewer has left.
     */
    private async goOn(state: DvdMenuState, path: string, hasLeft: () => boolean, query?: Record<string, unknown>): Promise<DvdMenuState | null> {
        const startTime = Date.now();
        while (!hasLeft()) {
            try {
                return await this.post(`DvdMenus/${state.SessionId}/${path}`, { ...query, number: state.Number });
            } catch (err) {
                if (!isUnreachable(err) || Date.now() - startTime > RECONNECT_TIME) {
                    throw err;
                }
                console.warn('[dvdMenu] request failed', path, err);
            }

            await wait(RECONNECT_INTERVAL);
        }

        return null;
    }

    private async load<T>(action: () => Promise<T>): Promise<T> {
        loading.show();
        try {
            return await action();
        } finally {
            loading.hide();
        }
    }

    private getPictureUrl(state: DvdMenuState, picture: 'Background' | 'Overlay', query?: Record<string, unknown>) {
        return this.api.getUri(`DvdMenus/${state.SessionId}/Screens/${state.ScreenId}/${picture}`, {
            ...query,
            ApiKey: this.api.accessToken
        });
    }

    /**
     * Shows menus until the viewer picks a title or closes the menu.
     * @returns What to show next, or null if the menu was closed.
     */
    private async showMenu(firstState: DvdMenuState): Promise<DvdMenuState | null> {
        let state = firstState;
        let result: DvdMenuState | null = null;
        let selected = 0;
        let isBusy = false;

        const closeLabel = globalize.translate('ButtonClose');
        const dialog = new MenuDialog('dvdMenu', `
            <div class="dvdMenu-screen">
                <img class="dvdMenu-picture dvdMenu-background" alt="">
                <img class="dvdMenu-picture dvdMenu-overlay" alt="">
                <div class="dvdMenu-buttons"></div>
            </div>
            <button type="button" is="paper-icon-button-light" class="dvdMenu-close autoSize" title="${closeLabel}" aria-label="${closeLabel}">
                <span class="material-icons close" aria-hidden="true"></span>
            </button>`);
        const dlg = dialog.element;

        const screen = dlg.querySelector<HTMLElement>('.dvdMenu-screen')!;
        const background = dlg.querySelector<HTMLImageElement>('.dvdMenu-background')!;
        const overlay = dlg.querySelector<HTMLImageElement>('.dvdMenu-overlay')!;
        const buttons = dlg.querySelector<HTMLElement>('.dvdMenu-buttons')!;
        const closeButton = dlg.querySelector<HTMLElement>('.dvdMenu-close')!;
        let overlays: HTMLImageElement[] = [];

        const select = (number: number) => {
            selected = number;
            overlay.src = overlays[number].src;
        };

        const focusButton = (number: number) => {
            const button = buttons.children[number - 1] as HTMLElement | undefined;
            (button ?? closeButton).focus();
        };

        const press = async (number: number) => {
            if (isBusy || dialog.isClosing) {
                return;
            }

            isBusy = true;
            dlg.classList.add('dvdMenu-busy');
            select(number);
            overlay.src = this.getPictureUrl(state, 'Overlay', { button: number, pressed: true });
            try {
                const [ next ] = await Promise.all([
                    this.goOn(state, `Buttons/${number}`, () => dialog.isClosing),
                    wait(PRESS_TIME)
                ]);

                if (!next || dialog.isClosing) {
                    // The viewer closed the menu before the answer came.
                    return;
                }

                if (next.Type === 'Menu') {
                    render(next);
                } else {
                    result = next;
                    dialog.close();
                }
            } catch (err) {
                console.error('[dvdMenu] failed to press button', err);
                if (!dialog.isClosing) {
                    toast(globalize.translate('ErrorDefault'));
                    dialog.close();
                }
            } finally {
                isBusy = false;
                dlg.classList.remove('dvdMenu-busy');
            }
        };

        const move = (direction: DvdMenuDirection) => {
            const next = getNextButton(state, selected, direction);
            if (isBusy || !state.Buttons.length) {
                return;
            }

            focusButton(next);
            if (next !== selected || state.Buttons[next - 1].PressOnSelect) {
                select(next);
            }

            if (state.Buttons[next - 1].PressOnSelect) {
                void press(next);
            }
        };

        const render = (newState: DvdMenuState) => {
            state = newState;
            // DVDs are either 4:3 or 16:9.
            screen.classList.toggle('dvdMenu-screen-wide', state.AspectRatio > 1.5);
            background.src = this.getPictureUrl(state, 'Background');

            // Load each button's highlight up front, so moving around is instant.
            overlays = [ 0, ...state.Buttons.map((_, index) => index + 1) ].map(number => {
                const image = new Image();
                image.src = this.getPictureUrl(state, 'Overlay', { button: number });
                return image;
            });

            buttons.innerHTML = '';
            buttons.append(...state.Buttons.map((button, index) => {
                const number = index + 1;
                const element = document.createElement('button');
                element.type = 'button';
                element.className = 'dvdMenu-button';
                element.setAttribute('aria-label', globalize.translate('DiscMenuButton', number, state.Buttons.length));
                element.style.left = `${button.Left / state.Width * 100}%`;
                element.style.top = `${button.Top / state.Height * 100}%`;
                element.style.width = `${button.Width / state.Width * 100}%`;
                element.style.height = `${button.Height / state.Height * 100}%`;
                element.addEventListener('focus', () => {
                    if (!isBusy) {
                        select(number);
                    }
                });
                element.addEventListener('mousemove', () => {
                    if (!isBusy && document.activeElement !== element) {
                        element.focus();
                    }
                });
                element.addEventListener('click', () => {
                    void press(number);
                });
                return element;
            }));

            select(state.SelectedButton);
            focusButton(state.SelectedButton);
        };

        dlg.addEventListener('keydown', (e: KeyboardEvent) => {
            if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) {
                return;
            }

            const direction = DIRECTION_KEYS[e.key];
            if (direction) {
                move(direction);
            } else if (e.key === 'Escape') {
                dialog.close();
            } else {
                return;
            }

            // Nobody else gets to know that the viewer is there, and the screen saver would start.
            inputManager.notify();
            e.preventDefault();
            e.stopPropagation();
        });

        // Remote controls and gamepads.
        const onCommand = (e: CustomEvent<{ command: string }>) => {
            const { command } = e.detail;
            if (Object.values(DIRECTION_KEYS).includes(command as DvdMenuDirection)) {
                e.preventDefault();
                e.stopPropagation();
                move(command as DvdMenuDirection);
            } else if (command === 'back') {
                e.preventDefault();
                e.stopPropagation();
                dialog.close();
            }
        };

        dialog.onFocusLost = () => focusButton(selected);
        closeButton.addEventListener('click', () => dialog.close());
        inputManager.on(dlg, onCommand);
        try {
            const closed = dialog.open();
            render(state);
            await closed;
        } finally {
            inputManager.off(dlg, onCommand);
        }

        return result;
    }

    /**
     * Plays a title.
     * @param state The title.
     * @param hasMovedOn Tells whether the viewer has moved on to something else.
     * @returns What the disc shows after it, or null if the viewer moved on to something else or there is no menu to go
     * back to.
     */
    private async playTitle(state: DvdMenuState, hasMovedOn: () => boolean): Promise<DvdMenuState | null> {
        const result = await playDiscTitle(this.item, state);
        if (!result) {
            return null;
        }

        if (result.hasEnded) {
            return this.load(() => this.goOn(state, 'TitleEnded', hasMovedOn));
        }

        // Stopping early goes back to the menu, as a remote control's menu button does.
        const next = await this.load(() => this.goOn(state, 'Menu', hasMovedOn, { positionTicks: result.positionTicks }));
        const hasMenu = next?.Type !== 'Title' || next.MediaSourceId !== state.MediaSourceId;
        return hasMenu ? next : null;
    }
}
