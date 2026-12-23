import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import type { ApiClient } from 'jellyfin-apiclient';

import dialogHelper from 'components/dialogHelper/dialogHelper';
import { playDiscTitle } from 'components/discMenu/discTitle';
import loading from 'components/loading/loading';
import toast from 'components/toast/toast';
import globalize from 'lib/globalize';
import { ServerConnections } from 'lib/jellyfin-apiclient';
import inputManager from 'scripts/inputManager';

import { type DvdMenuDirection, type DvdMenuState, getNextButton } from './dvdMenuState';

import 'elements/emby-button/paper-icon-button-light';
import './dvdMenu.scss';

/** How long to show a button as pressed, in milliseconds. */
const PRESS_TIME = 200;

const DIRECTION_KEYS: Record<string, DvdMenuDirection> = {
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right'
};

/** Shows the menus of a DVD image and plays the titles they lead to. The server runs the disc. */
export class DvdMenuPlayer {
    private readonly item: BaseItemDto;
    private readonly apiClient: ApiClient;
    private sessionId?: string;

    constructor(item: BaseItemDto) {
        this.item = item;
        const apiClient = ServerConnections.getApiClient(item);
        if (!apiClient) {
            throw new Error(`No connection to server ${item.ServerId}`);
        }
        this.apiClient = apiClient;
    }

    async run() {
        try {
            let state: DvdMenuState | null = await this.load(() => this.post(`Videos/${this.item.Id}/DvdMenu`, {
                skipToMenu: true,
                language: globalize.getCurrentLocale()
            }));
            while (state && state.Type !== 'Stopped') {
                state = state.Type === 'Menu' ? await this.showMenu(state) : await this.playTitle(state);
            }
        } finally {
            this.eject();
        }
    }

    private async post(path: string, query?: Record<string, unknown>): Promise<DvdMenuState> {
        const state: DvdMenuState = await this.apiClient.ajax({
            type: 'POST',
            url: this.apiClient.getUrl(path, query),
            dataType: 'json'
        });
        this.sessionId = state.SessionId;
        return state;
    }

    private async load<T>(action: () => Promise<T>): Promise<T> {
        loading.show();
        try {
            return await action();
        } finally {
            loading.hide();
        }
    }

    private eject() {
        if (this.sessionId) {
            this.apiClient.ajax({
                type: 'DELETE',
                url: this.apiClient.getUrl(`DvdMenus/${this.sessionId}`)
            }).catch((err: unknown) => {
                // The server forgets old sessions by itself.
                console.debug('[dvdMenu] failed to end the session', err);
            });
        }
    }

    private getPictureUrl(state: DvdMenuState, picture: 'Background' | 'Overlay', query?: Record<string, unknown>) {
        return this.apiClient.getUrl(`DvdMenus/${state.SessionId}/Screens/${state.ScreenId}/${picture}`, {
            ...query,
            ApiKey: this.apiClient.accessToken()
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

        const dlg = dialogHelper.createDialog({
            size: 'fullscreen',
            removeOnClose: true,
            scrollY: false,
            autoFocus: false,
            entryAnimation: 'fadein'
        });
        dlg.classList.add('dvdMenu');
        dlg.setAttribute('role', 'dialog');
        dlg.setAttribute('aria-label', globalize.translate('DiscMenu'));

        const closeLabel = globalize.translate('ButtonClose');
        dlg.innerHTML = `
            <div class="dvdMenu-screen">
                <img class="dvdMenu-picture dvdMenu-background" alt="">
                <img class="dvdMenu-picture dvdMenu-overlay" alt="">
                <div class="dvdMenu-buttons"></div>
            </div>
            <button type="button" is="paper-icon-button-light" class="dvdMenu-close autoSize" title="${closeLabel}" aria-label="${closeLabel}">
                <span class="material-icons close" aria-hidden="true"></span>
            </button>`;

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
            if (isBusy) {
                return;
            }

            isBusy = true;
            dlg.classList.add('dvdMenu-busy');
            select(number);
            overlay.src = this.getPictureUrl(state, 'Overlay', { button: number, pressed: true });
            try {
                const [ next ] = await Promise.all([
                    this.post(`DvdMenus/${state.SessionId}/Buttons/${number}`),
                    new Promise(resolve => {
                        setTimeout(resolve, PRESS_TIME);
                    })
                ]);

                if (next.Type === 'Menu') {
                    render(next);
                } else {
                    result = next;
                    dialogHelper.close(dlg);
                }
            } catch (err) {
                console.error('[dvdMenu] failed to press button', err);
                toast(globalize.translate('ErrorDefault'));
                dialogHelper.close(dlg);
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
                dialogHelper.close(dlg);
            } else {
                return;
            }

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
                dialogHelper.close(dlg);
            }
        };

        closeButton.addEventListener('click', () => dialogHelper.close(dlg));
        inputManager.on(dlg, onCommand);
        try {
            const closed = dialogHelper.open(dlg);
            render(state);
            await closed;
        } finally {
            inputManager.off(dlg, onCommand);
        }

        return result;
    }

    /**
     * Plays a title.
     * @returns What the disc shows after it, or null if the viewer moved on to something else or there is no menu to go
     * back to.
     */
    private async playTitle(state: DvdMenuState): Promise<DvdMenuState | null> {
        const result = await playDiscTitle(this.item, state);
        if (!result) {
            return null;
        }

        if (result.hasEnded) {
            return this.load(() => this.post(`DvdMenus/${state.SessionId}/TitleEnded`));
        }

        // Stopping early goes back to the menu, as a remote control's menu button does.
        const next = await this.load(() => this.post(`DvdMenus/${state.SessionId}/Menu`, { positionTicks: result.positionTicks }));
        const hasMenu = next.Type !== 'Title' || next.MediaSourceId !== state.MediaSourceId;
        return hasMenu ? next : null;
    }
}
