/* eslint-disable compat/compat -- isBlurayMenuSupported checks for all of these */
import type { Api } from '@jellyfin/sdk';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { isAxiosError } from 'axios';

import { getItemApi, sendRequest } from 'components/discMenu/discMenuApi';
import { playDiscTitle } from 'components/discMenu/discTitle';
import { MenuDialog } from 'components/discMenu/menuDialog';
import { getMenuButtonsHtml, listenToMenuKeys, type MenuKey } from 'components/discMenu/menuKeys';
import { markPlace } from 'components/discMenu/viewer';
import loading from 'components/loading/loading';
import toast from 'components/toast/toast';
import globalize from 'lib/globalize';

import { BlurayMenuBackground } from './blurayMenuBackground';
import { type BlurayMenuMessage, type BlurayMenuVideo, readMessages } from './blurayMenuMessages';

import './blurayMenu.scss';

/** How long the on-screen keys stay after the mouse stops, in milliseconds. */
const PAD_TIME = 3000;

/** How long to wait for an answer, in milliseconds. */
const REQUEST_TIMEOUT = 10_000;

/** How long the updates may stop, in milliseconds. The server sends something at least every 15 seconds. */
const MAX_SILENCE = 40_000;

/** How long to try to reach the server again, in milliseconds. It ends the menu if nobody does for this long. */
const RECONNECT_TIME = 30_000;
const RECONNECT_INTERVAL = 1000;

/** How often to try after that while a title plays, in milliseconds. The server keeps the menu for hours then. */
const TITLE_RECONNECT_INTERVAL = 5000;

/** A transparent picture. Without one, Android apps show a large placeholder until a video starts. */
const EMPTY_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/** How many pictures may fail to draw before the menu closes. After each, a new connection brings the whole picture again. */
const MAX_DRAWING_FAILURES = 3;

const wait = (time: number) => new Promise(resolve => {
    setTimeout(resolve, time);
});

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
    private readonly api: Api;
    private readonly canvas = document.createElement('canvas');
    private connection?: AbortController;
    /** When the connection was lost, or since when the viewer has been waiting for it. */
    private lostTime?: number;
    private sessionId?: string;
    private lastRequest: Promise<unknown> = Promise.resolve();
    /** How many requests wait for an answer. */
    private waitingRequests = 0;
    private video?: BlurayMenuVideo;
    private lastVideoNumber?: number;
    private hasStopped = false;
    /** Whether the server couldn't show what the menu wants to show now. */
    private hasFailed = false;
    private hasReportedFailure = false;
    private drawingFailures = 0;
    /** Whether there was a menu to see or to use since the last title. */
    private hasShownMenu = false;
    private onUpdate?: () => void;

    constructor(item: BaseItemDto) {
        this.item = item;
        this.api = getItemApi(item);
        this.canvas.className = 'blurayMenu-picture';
    }

    /** Asks the server to open the disc. */
    async open() {
        loading.show();
        try {
            const session = await sendRequest<{ SessionId: string }>(this.api, 'POST', `Videos/${this.item.Id}/BlurayMenu`, {
                language: globalize.getCurrentLocale()
            });
            this.sessionId = session.SessionId;
        } finally {
            loading.hide();
        }
    }

    /** Shows what is on the disc, until the viewer closes a menu or moves on to something else. */
    async run() {
        const hasMovedOn = markPlace();
        void this.receiveUpdates();

        let title = await this.showMenu();
        while (title && !hasMovedOn()) {
            const result = await playDiscTitle(this.item, title);
            if (!result) {
                return;
            }

            // Otherwise the disc went on by itself.
            if (this.video === title) {
                this.video = undefined;
                if (result.hasEnded) {
                    this.post('TitleEnded', { number: title.Number }, true);
                } else {
                    // Stopping early goes back to the menu, as a remote control's menu button does. Some menus can
                    // resume the title from there.
                    this.post('Menu', { number: title.Number, positionTicks: result.positionTicks }, true);
                }
            }

            const lastTitle = title;
            title = await this.showMenu();
            if (!result.hasEnded && !this.hasShownMenu && title?.MediaSourceId === lastTitle.MediaSourceId) {
                // The disc has no menu to go back to.
                return;
            }
        }
    }

    /** Tells the server that the disc isn't needed anymore. */
    close() {
        this.hasStopped = true;
        this.connection?.abort();
        if (this.sessionId) {
            sendRequest(this.api, 'DELETE', `BlurayMenus/${this.sessionId}`).catch((err: unknown) => {
                // The server ends menus that nobody watches by itself.
                console.debug('[blurayMenu] failed to end the menu', err);
            });
        }
    }

    /**
     * Sends a request after the ones before it, so that keys arrive in the order they were pressed.
     * @param path The request.
     * @param params Its parameters.
     * @param isNeeded Whether the menu can't go on without it. The viewer can press a key again.
     */
    private post(path: string, params?: Record<string, number>, isNeeded = false) {
        this.waitingRequests++;
        this.lastRequest = this.lastRequest.then(() => this.send(path, params, isNeeded)).finally(() => {
            this.waitingRequests--;
        });
    }

    private async send(path: string, params: Record<string, number> | undefined, isNeeded: boolean) {
        const startTime = Date.now();
        while (!this.hasStopped) {
            try {
                await sendRequest(this.api, 'POST', `BlurayMenus/${this.sessionId}/${path}`, params, REQUEST_TIMEOUT);
                return;
            } catch (err) {
                console.warn('[blurayMenu] request failed', path, err);
                const hasMenuEnded = isAxiosError(err) && err.response?.status === 404;
                if (hasMenuEnded || (isNeeded && Date.now() - startTime > RECONNECT_TIME)) {
                    this.stop();
                } else if (!isNeeded) {
                    return;
                }
            }

            await wait(RECONNECT_INTERVAL);
        }
    }

    private stop() {
        this.hasStopped = true;
        this.onUpdate?.();
    }

    /** Tells the viewer about a failure, once. */
    private reportFailure(text: string) {
        if (!this.hasReportedFailure) {
            this.hasReportedFailure = true;
            toast(globalize.translate(text));
        }
    }

    /** Keeps up with what the menu shows, also while a title plays. */
    private async receiveUpdates() {
        while (!this.hasStopped) {
            const hasMenuEnded = await this.receiveUntilLost(() => {
                this.lostTime = undefined;
            });

            this.lostTime ??= Date.now();
            const isLostForLong = Date.now() - this.lostTime > RECONNECT_TIME;
            if (hasMenuEnded || (isLostForLong && this.onUpdate)) {
                break;
            }

            // The menu stays open for a while, so a short network failure does no harm. Neither does a long one during
            // a title, such as while the device sleeps.
            await wait(isLostForLong ? TITLE_RECONNECT_INTERVAL : RECONNECT_INTERVAL);
        }

        this.stop();
    }

    /**
     * Receives updates for as long as the connection lasts.
     * @param onData Called whenever something arrives.
     * @returns Whether the menu has ended.
     */
    private async receiveUntilLost(onData: () => void): Promise<boolean> {
        const connection = new AbortController();
        this.connection = connection;
        let timer = setTimeout(() => connection.abort(), REQUEST_TIMEOUT);
        const onArrival = () => {
            clearTimeout(timer);
            timer = setTimeout(() => connection.abort(), MAX_SILENCE);
            onData();
        };

        try {
            // This answer lasts as long as the menu, so it has to be read while it arrives.
            const response = await fetch(this.api.getUri(`BlurayMenus/${this.sessionId}/Updates`), {
                headers: { Authorization: this.api.authorizationHeader },
                signal: connection.signal
            });
            if (response.status === 404) {
                return true;
            }
            if (!response.ok || !response.body) {
                throw new Error(`Response status ${response.status}`);
            }

            onArrival();
            for await (const message of readMessages(response.body, onArrival, connection.signal)) {
                await this.showUpdate(message);
            }
        } catch (err) {
            if (!this.hasStopped) {
                console.warn('[blurayMenu] lost the connection', err);
            }
        } finally {
            clearTimeout(timer);
            connection.abort();
        }

        return false;
    }

    private async showUpdate(message: BlurayMenuMessage) {
        switch (message.type) {
            case 'size':
                this.canvas.width = message.width;
                this.canvas.height = message.height;
                break;
            case 'picture':
                try {
                    await this.draw(message.picture, message.left, message.top);
                } catch (err) {
                    if (++this.drawingFailures > MAX_DRAWING_FAILURES) {
                        console.error('[blurayMenu] gave up on drawing the menu', err);
                        this.stop();
                    }

                    throw err;
                }

                // Otherwise the menu is complete once the video plays.
                if (this.onUpdate && !this.video) {
                    loading.hide();
                }
                break;
            case 'video':
                // The server repeats the last one for every new connection.
                if (message.video.Number !== this.lastVideoNumber) {
                    this.lastVideoNumber = message.video.Number;
                    this.video = message.video;
                    this.hasFailed = false;
                    this.hasReportedFailure = false;
                }
                this.onUpdate?.();
                break;
            case 'error':
                console.error('[blurayMenu] the menu failed:', message.reason);
                this.hasFailed = true;
                this.onUpdate?.();
                break;
        }
    }

    /** Draws the new picture of an area of the menu's graphics. */
    private async draw(picture: Blob, left: number, top: number) {
        const bitmap = await createImageBitmap(picture);
        try {
            const context = this.canvas.getContext('2d')!;
            context.clearRect(left, top, bitmap.width, bitmap.height);
            context.drawImage(bitmap, left, top);
        } finally {
            bitmap.close();
        }
    }

    /**
     * Shows the menu until it starts a title or the viewer closes it.
     * @returns The title, or null if the menu was closed.
     */
    private async showMenu(): Promise<BlurayMenuVideo | null> {
        let title: BlurayMenuVideo | null = null;
        let shown: BlurayMenuVideo | undefined;
        let padTimer: ReturnType<typeof setTimeout> | undefined;
        this.hasShownMenu = false;
        // If the connection was lost during a title, the viewer only starts to wait for it now.
        this.lostTime &&= Date.now();

        const dialog = new MenuDialog('blurayMenu', `
            <div class="blurayMenu-screen" tabindex="0">
                <video class="blurayMenu-picture" poster="${EMPTY_POSTER}" playsinline></video>
            </div>
            ${getMenuButtonsHtml()}`);
        const dlg = dialog.element;

        const screen = dlg.querySelector<HTMLElement>('.blurayMenu-screen')!;
        const videoElement = dlg.querySelector('video')!;
        screen.append(this.canvas);
        const background = new BlurayMenuBackground(videoElement, this.item, this.api);

        const press = (key: MenuKey, isRepeated: boolean) => {
            // The menu would go on moving after a key is released if the server answers slower than that repeats.
            if (dialog.isClosing || (isRepeated && this.waitingRequests)) {
                return;
            }

            this.hasShownMenu = true;
            background.allowSound();
            this.post(`Keys/${key}`);
        };

        const update = () => {
            if (dialog.isClosing) {
                return;
            }

            if (this.hasStopped) {
                this.reportFailure('ErrorDefault');
                dialog.close();
            } else if (this.video?.IsTitle) {
                title = this.video;
                dialog.close();
            } else if (this.hasFailed) {
                // The menu may still go on, or have something else to choose.
                this.reportFailure('PlaybackError.SERVER_ERROR');
                loading.hide();
            } else if (this.video && this.video !== shown) {
                shown = this.video;
                this.hasShownMenu = true;
                background.play(this.video).catch((err: unknown) => {
                    // The menu still works without its background. A new connection is another chance for it.
                    console.error('[blurayMenu] failed to play the background', err);
                    shown = undefined;
                    loading.hide();
                });
            }
        };

        const showPad = () => {
            dlg.classList.add('blurayMenu-withPad');
            clearTimeout(padTimer);
            padTimer = setTimeout(() => dlg.classList.remove('blurayMenu-withPad'), PAD_TIME);
        };

        dialog.onFocusLost = () => screen.focus();
        dlg.addEventListener('pointermove', showPad);
        dlg.addEventListener('pointerdown', showPad);
        const stopListening = listenToMenuKeys(dlg, screen, press, () => dialog.close());
        loading.show();
        try {
            const closed = dialog.open();
            screen.focus();
            this.onUpdate = update;
            update();
            await closed;
        } finally {
            this.onUpdate = undefined;
            clearTimeout(padTimer);
            stopListening();
            background.stop();
            loading.hide();
        }

        return title;
    }
}

/* eslint-enable compat/compat */
