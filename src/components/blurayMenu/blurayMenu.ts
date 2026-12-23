/* eslint-disable compat/compat -- isBlurayMenuSupported checks for all of these */
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import type { ApiClient } from 'jellyfin-apiclient';

import dialogHelper from 'components/dialogHelper/dialogHelper';
import { playDiscTitle } from 'components/discMenu/discTitle';
import loading from 'components/loading/loading';
import toast from 'components/toast/toast';
import globalize from 'lib/globalize';
import { ServerConnections } from 'lib/jellyfin-apiclient';
import inputManager from 'scripts/inputManager';

import { BlurayMenuBackground } from './blurayMenuBackground';
import { type BlurayMenuVideo, readMessages } from './blurayMenuMessages';

import 'elements/emby-button/paper-icon-button-light';
import './blurayMenu.scss';

type BlurayMenuKey = 'Up' | 'Down' | 'Left' | 'Right' | 'Enter';

/** How long the on-screen keys stay after the mouse stops, in milliseconds. */
const PAD_TIME = 3000;

const KEYBOARD_KEYS: Record<string, BlurayMenuKey> = {
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Enter: 'Enter'
};

/** Remote controls and gamepads. */
const COMMAND_KEYS: Record<string, BlurayMenuKey> = {
    up: 'Up',
    down: 'Down',
    left: 'Left',
    right: 'Right',
    select: 'Enter'
};

/**
 * Checks whether this browser can show Blu-ray menus, which old ones can't.
 * @returns _true_ if it can.
 */
export function isBlurayMenuSupported(): boolean {
    return [ 'AbortController', 'ReadableStream', 'TextDecoder', 'createImageBitmap' ].every(feature => feature in window);
}

/**
 * Shows the menu of a Blu-ray image and plays the titles it leads to.
 * The server runs the disc's menu program and sends what it draws, so all there is to do here is to show that and to
 * pass on the keys.
 */
export class BlurayMenuPlayer {
    private readonly item: BaseItemDto;
    private readonly apiClient: ApiClient;
    private readonly canvas = document.createElement('canvas');
    private readonly abortController = new AbortController();
    private sessionId?: string;
    private lastRequest: Promise<unknown> = Promise.resolve();
    private video?: BlurayMenuVideo;
    private hasStopped = false;
    /** Whether there was a menu to see or to use since the last title. */
    private hasShownMenu = false;
    private onUpdate?: () => void;

    constructor(item: BaseItemDto) {
        this.item = item;
        const apiClient = ServerConnections.getApiClient(item);
        if (!apiClient) {
            throw new Error(`No connection to server ${item.ServerId}`);
        }
        this.apiClient = apiClient;
        this.canvas.className = 'blurayMenu-picture';
    }

    async run() {
        try {
            loading.show();
            const session: { SessionId: string } = await this.apiClient.ajax({
                type: 'POST',
                url: this.apiClient.getUrl(`Videos/${this.item.Id}/BlurayMenu`),
                dataType: 'json'
            });
            this.sessionId = session.SessionId;
            void this.receiveUpdates();

            let title = await this.showMenu();
            while (title) {
                const result = await playDiscTitle(this.item, title);
                if (!result) {
                    return;
                }

                // Stopping early goes back to the menu, as a remote control's menu button does.
                this.video = undefined;
                if (result.hasEnded) {
                    this.post('TitleEnded');
                } else {
                    // Some menus can resume the title from there.
                    this.post('Menu', { positionTicks: result.positionTicks });
                }

                const lastTitle = title;
                title = await this.showMenu();
                if (!result.hasEnded && !this.hasShownMenu && title?.MediaSourceId === lastTitle.MediaSourceId) {
                    // The disc has no menu to go back to.
                    return;
                }
            }
        } finally {
            loading.hide();
            this.close();
        }
    }

    /** Sends a request after the ones before it, so that keys arrive in the order they were pressed. */
    private post(path: string, params?: Record<string, number>) {
        this.lastRequest = this.lastRequest.then(() => this.apiClient.ajax({
            type: 'POST',
            url: this.apiClient.getUrl(`BlurayMenus/${this.sessionId}/${path}`, params)
        })).catch((err: unknown) => {
            console.error('[blurayMenu] request failed', path, err);
            this.stop();
        });
    }

    private close() {
        this.abortController.abort();
        if (this.sessionId) {
            this.apiClient.ajax({
                type: 'DELETE',
                url: this.apiClient.getUrl(`BlurayMenus/${this.sessionId}`)
            }).catch((err: unknown) => {
                // The server ends menus that nobody watches by itself.
                console.debug('[blurayMenu] failed to end the menu', err);
            });
        }
    }

    private stop() {
        this.hasStopped = true;
        this.onUpdate?.();
    }

    /** Keeps up with what the menu shows, also while a title plays. */
    private async receiveUpdates() {
        try {
            const headers: Record<string, string> = {};
            this.apiClient.setRequestHeaders(headers);
            const response = await fetch(this.apiClient.getUrl(`BlurayMenus/${this.sessionId}/Updates`), {
                headers,
                signal: this.abortController.signal
            });
            if (!response.ok || !response.body) {
                throw new Error(`Response status ${response.status}`);
            }

            const context = this.canvas.getContext('2d')!;
            for await (const message of readMessages(response.body)) {
                switch (message.type) {
                    case 'size':
                        this.canvas.width = message.width;
                        this.canvas.height = message.height;
                        break;
                    case 'picture': {
                        const picture = await createImageBitmap(message.picture);
                        context.clearRect(message.left, message.top, picture.width, picture.height);
                        context.drawImage(picture, message.left, message.top);
                        picture.close();
                        break;
                    }
                    case 'video':
                        this.video = message.video;
                        this.onUpdate?.();
                        break;
                    case 'error':
                        console.error('[blurayMenu] the menu failed:', message.reason);
                        break;
                }
            }
        } catch (err) {
            if (!this.abortController.signal.aborted) {
                console.error('[blurayMenu] lost the menu', err);
            }
        }

        this.stop();
    }

    /**
     * Shows the menu until it starts a title or the viewer closes it.
     * @returns The title, or null if the menu was closed.
     */
    private async showMenu(): Promise<BlurayMenuVideo | null> {
        let title: BlurayMenuVideo | null = null;
        let shown: BlurayMenuVideo | undefined;
        let isClosing = false;
        let padTimer: ReturnType<typeof setTimeout> | undefined;
        this.hasShownMenu = false;

        const dlg = dialogHelper.createDialog({
            size: 'fullscreen',
            removeOnClose: true,
            scrollY: false,
            autoFocus: false,
            entryAnimation: 'fadein'
        });
        dlg.classList.add('blurayMenu');
        dlg.setAttribute('role', 'dialog');
        dlg.setAttribute('aria-label', globalize.translate('DiscMenu'));

        const createButton = (className: string, icon: string, label: string) => `
            <button type="button" is="paper-icon-button-light" class="${className} autoSize" title="${label}" aria-label="${label}">
                <span class="material-icons ${icon}" aria-hidden="true"></span>
            </button>`;
        dlg.innerHTML = `
            <div class="blurayMenu-screen" tabindex="-1">
                <video class="blurayMenu-picture" playsinline></video>
            </div>
            ${createButton('blurayMenu-close', 'close', globalize.translate('ButtonClose'))}
            <div class="blurayMenu-pad">
                ${createButton('blurayMenu-key blurayMenu-keyUp', 'keyboard_arrow_up', globalize.translate('Up'))}
                ${createButton('blurayMenu-key blurayMenu-keyLeft', 'keyboard_arrow_left', globalize.translate('ButtonArrowLeft'))}
                ${createButton('blurayMenu-key blurayMenu-keyEnter', 'radio_button_checked', globalize.translate('ButtonOk'))}
                ${createButton('blurayMenu-key blurayMenu-keyRight', 'keyboard_arrow_right', globalize.translate('ButtonArrowRight'))}
                ${createButton('blurayMenu-key blurayMenu-keyDown', 'keyboard_arrow_down', globalize.translate('Down'))}
            </div>`;

        const screen = dlg.querySelector<HTMLElement>('.blurayMenu-screen')!;
        const videoElement = dlg.querySelector('video')!;
        const closeButton = dlg.querySelector<HTMLElement>('.blurayMenu-close')!;
        screen.append(this.canvas);
        const background = new BlurayMenuBackground(videoElement, this.item, this.apiClient);

        const close = () => {
            if (!isClosing) {
                isClosing = true;
                dialogHelper.close(dlg);
            }
        };

        const press = (key: BlurayMenuKey) => {
            if (!isClosing) {
                this.hasShownMenu = true;
                this.post(`Keys/${key}`);
            }
        };

        const update = () => {
            if (this.hasStopped) {
                if (!isClosing) {
                    toast(globalize.translate('ErrorDefault'));
                }
                close();
            } else if (this.video?.IsTitle) {
                title = this.video;
                close();
            } else if (this.video && this.video !== shown) {
                shown = this.video;
                this.hasShownMenu = true;
                background.play(this.video).catch((err: unknown) => {
                    // The menu still works without its background.
                    console.error('[blurayMenu] failed to play the background', err);
                    loading.hide();
                });
            }
        };

        const showPad = () => {
            dlg.classList.add('blurayMenu-withPad');
            clearTimeout(padTimer);
            padTimer = setTimeout(() => dlg.classList.remove('blurayMenu-withPad'), PAD_TIME);
        };

        dlg.addEventListener('keydown', (e: KeyboardEvent) => {
            if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) {
                return;
            }

            const key = KEYBOARD_KEYS[e.key];
            if (key === 'Enter' && e.target === closeButton) {
                return;
            }

            if (key) {
                press(key);
            } else if (e.key === 'Escape') {
                close();
            } else {
                return;
            }

            e.preventDefault();
            e.stopPropagation();
        });

        const onCommand = (e: CustomEvent<{ command: string }>) => {
            const { command } = e.detail;
            if (COMMAND_KEYS[command]) {
                press(COMMAND_KEYS[command]);
            } else if (command === 'back') {
                close();
            } else {
                return;
            }

            e.preventDefault();
            e.stopPropagation();
        };

        for (const key of Object.values(KEYBOARD_KEYS)) {
            const button = dlg.querySelector<HTMLElement>(`.blurayMenu-key${key}`)!;
            button.tabIndex = -1;
            button.addEventListener('click', () => {
                press(key);
                screen.focus();
            });
        }

        dlg.addEventListener('pointermove', showPad);
        dlg.addEventListener('pointerdown', showPad);
        closeButton.addEventListener('click', close);
        videoElement.addEventListener('playing', () => loading.hide());
        inputManager.on(dlg, onCommand);
        loading.show();
        try {
            const closed = dialogHelper.open(dlg);
            screen.focus();
            this.onUpdate = update;
            update();
            await closed;
        } finally {
            isClosing = true;
            this.onUpdate = undefined;
            clearTimeout(padTimer);
            inputManager.off(dlg, onCommand);
            background.stop();
            loading.hide();
        }

        return title;
    }
}

/* eslint-enable compat/compat */
