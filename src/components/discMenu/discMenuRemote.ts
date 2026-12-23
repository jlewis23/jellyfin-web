import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import escapeHtml from 'escape-html';
import { history } from 'RootAppRouter';

import { PlaybackManagerEvent } from 'apps/legacy/features/playback/constants/playbackManagerEvent';
import dialogHelper from 'components/dialogHelper/dialogHelper';
import loading from 'components/loading/loading';
import { playbackManager } from 'components/playback/playbackmanager';
import { appRouter } from 'components/router/appRouter';
import toast from 'components/toast/toast';
import globalize from 'lib/globalize';
import Events, { type Event } from 'utils/events';

import { waitForDialogs } from './discTitle';
import { getMenuButtonsHtml, listenToMenuKeys, type MenuKey } from './menuKeys';

import './discMenuRemote.scss';

/** What the TV shows of the disc: its menu, a title that leads back to the menu, or nothing. */
type DiscState = 'Menu' | 'Title' | 'Closed';

interface DiscMenuChange {
    State: DiscState;
    Error?: 'Busy' | 'Failed';
}

/** The player of a device that can show disc menus. */
interface DiscMenuPlayer {
    showDiscMenu(options: { items: BaseItemDto[], language?: string }): Promise<void>;
    sendCommand(cmd: { Name: string }): void;
    isPlaying(): boolean;
    stop(): void;
}

const KEY_COMMANDS: Record<MenuKey, string> = {
    Up: 'MoveUp',
    Down: 'MoveDown',
    Left: 'MoveLeft',
    Right: 'MoveRight',
    Enter: 'Select'
};

/** How long the TV may take to open the menu, in milliseconds. */
const OPENING_TIME = 30000;

/** How long to wait for late messages about a title that has ended, in milliseconds. An error's dialog opens after 300. */
const MESSAGE_TIME = 500;

/** How long the app may take to go back to another page after a title, in milliseconds. */
const PAGE_TIME = 3000;

const wait = (time: number) => new Promise(resolve => {
    setTimeout(resolve, time);
});

/** Waits until a condition is met, but not longer than PAGE_TIME. */
async function waitUntil(isMet: () => boolean) {
    const end = Date.now() + PAGE_TIME;
    while (!isMet() && Date.now() < end) {
        await wait(50);
    }
}

const getPage = () => history.location.pathname + history.location.search;

/**
 * The remote control for a disc's menu on a TV.
 * It is open on this device for as long as the TV shows the menu, and comes back after each title.
 */
export class DiscMenuRemote {
    private readonly item: BaseItemDto;
    private readonly player: DiscMenuPlayer;
    /** What the TV shows, once it has answered. */
    private state?: DiscState;
    private readonly waiting: (() => void)[] = [];
    private shownPage = getPage();

    constructor(item: BaseItemDto, player: DiscMenuPlayer) {
        this.item = item;
        this.player = player;
    }

    /** Whether the TV shows something of the disc, or is about to. */
    get isActive() {
        return this.state !== 'Closed';
    }

    /** Opens the menu on the TV. Once that has answered, the remote takes care of itself. */
    async open() {
        this.startListening();
        loading.show();
        try {
            await this.player.showDiscMenu({ items: [ this.item ], language: globalize.getCurrentLocale() });
            await Promise.race([ this.waitWhile(undefined), wait(OPENING_TIME) ]);
            if (!this.state) {
                this.player.stop();
                throw new Error('the TV does not answer');
            }
        } catch (err) {
            this.stopListening();
            this.end();
            throw err;
        } finally {
            loading.hide();
        }

        void this.follow();
    }

    /** Waits for the menu that comes back after the title on the TV, if something else than this remote has opened it. */
    followTitle() {
        this.startListening();
        this.setState('Title');
        void this.follow();
    }

    /** Puts the remote away for good, because the TV has something else to show or is gone. */
    end() {
        this.setState('Closed');
    }

    /** Shows the remote whenever the TV shows the menu, until that is closed. */
    private async follow() {
        try {
            while (this.state !== 'Closed') {
                if (this.state === 'Menu') {
                    await this.showRemote();
                } else {
                    await this.waitWhile('Title');
                    await this.waitForPage();
                }
            }
        } catch (err) {
            console.error('[discMenuRemote] failed to show the remote', err);
        } finally {
            this.stopListening();
        }
    }

    private startListening() {
        Events.on(this.player, 'discmenuchange', this.onDiscMenuChange);
        Events.on(playbackManager, PlaybackManagerEvent.PlayerChange, this.onPlayerChange);
        document.addEventListener('viewshow', this.onPageShow);
    }

    private stopListening() {
        Events.off(this.player, 'discmenuchange', this.onDiscMenuChange);
        Events.off(playbackManager, PlaybackManagerEvent.PlayerChange, this.onPlayerChange);
        document.removeEventListener('viewshow', this.onPageShow);
    }

    private readonly onDiscMenuChange = (_e: Event, { State, Error: error }: DiscMenuChange) => {
        if (this.state === 'Closed') {
            return;
        }

        if (error) {
            console.error('[discMenuRemote] the TV reports an error', error);
            // The server only runs a few Blu-ray menus at a time.
            toast(globalize.translate(error === 'Busy' ? 'DiscMenuServerBusy' : 'ErrorDefault'));
        } else if (State === 'Closed' && !this.state) {
            // It answers an earlier question, not the request to open the menu.
            return;
        }

        this.setState(State);
    };

    private readonly onPlayerChange = (_e: Event, newPlayer?: unknown) => {
        if (newPlayer !== this.player) {
            this.end();
        }
    };

    private readonly onPageShow = () => {
        this.shownPage = getPage();
    };

    private setState(state: DiscState) {
        if (state !== this.state) {
            this.state = state;
            for (const resolve of this.waiting.splice(0)) {
                resolve();
            }
        }
    }

    private waitWhile(state: DiscState | undefined): Promise<void> {
        return new Promise(resolve => {
            if (this.state === state) {
                this.waiting.push(resolve);
            } else {
                resolve();
            }
        });
    }

    /** Waits until the app is done with the end of a title. Otherwise it could close or cover the remote. */
    private async waitForPage() {
        await wait(MESSAGE_TIME);
        // The page that controls the playback goes back when that stops.
        await waitUntil(() => !this.player.isPlaying());
        await appRouter.ready();
        await waitUntil(() => this.shownPage === getPage());
        await waitForDialogs();
    }

    /** Shows the remote until the TV leaves the menu. If the viewer closes it, that closes the menu, too. */
    private async showRemote() {
        let isClosing = false;
        let isMenuOpen = true;

        const dlg = dialogHelper.createDialog({
            size: 'fullscreen',
            removeOnClose: true,
            scrollY: false,
            autoFocus: false,
            entryAnimation: 'fadein'
        });
        dlg.classList.add('discMenuRemote');
        dlg.setAttribute('role', 'dialog');
        dlg.setAttribute('aria-label', globalize.translate('DiscMenu'));
        // Keeps the focus after a click beside the keys, which a keyboard needs.
        dlg.tabIndex = -1;

        const playerInfo = playbackManager.getPlayerInfo();
        dlg.innerHTML = `
            <h1>${escapeHtml(this.item.Name ?? '')}</h1>
            <div class="discMenuRemote-device secondaryText">
                <span class="material-icons cast_connected" aria-hidden="true"></span>
                ${escapeHtml(playerInfo?.deviceName || playerInfo?.name || '')}
            </div>
            ${getMenuButtonsHtml()}`;

        const close = () => {
            if (!isClosing) {
                isClosing = true;
                dialogHelper.close(dlg);
            }
        };

        const press = (key: MenuKey) => {
            if (!isClosing) {
                this.player.sendCommand({ Name: KEY_COMMANDS[key] });
            }
        };

        const stopListening = listenToMenuKeys(dlg, dlg, press, close);
        try {
            const closed = dialogHelper.open(dlg);
            dlg.focus();
            void this.waitWhile('Menu').then(() => {
                isMenuOpen = false;
                close();
            });
            await closed;
        } finally {
            isClosing = true;
            stopListening();
        }

        if (isMenuOpen) {
            // Nobody could use the menu anymore.
            this.player.stop();
            await this.waitWhile('Menu');
        }
    }
}
