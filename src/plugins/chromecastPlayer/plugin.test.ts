import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { followDiscTitle } from 'components/discMenu/discMenu';
import { playbackManager } from 'components/playback/playbackmanager';
import Events from 'utils/events';

import ChromecastPlayer from './plugin';

vi.mock('components/alert', () => ({ default: vi.fn() }));
vi.mock('components/discMenu/discMenu', () => ({ followDiscTitle: vi.fn() }));
vi.mock('components/playback/playbackmanager', () => ({
    playbackManager: { setActivePlayer: vi.fn(), removeActivePlayer: vi.fn() }
}));
vi.mock('lib/globalize', () => ({ default: { translate: (key: string) => key } }));
vi.mock('lib/jellyfin-apiclient', () => {
    const apiClient = {
        accessToken: () => 'token',
        deviceId: () => 'device',
        getCurrentUserId: () => 'user',
        getUser: () => Promise.resolve({ Configuration: { CastReceiverId: 'receiver' } }),
        serverAddress: () => 'http://server.test',
        serverId: () => 'server',
        serverVersion: () => '1'
    };
    return { ServerConnections: { currentApiClient: () => apiClient, currentUserId: 'user', getApiClient: () => apiClient } };
});
vi.mock('lib/jellyfin-apiclient/utils/getItems', () => ({ getItems: vi.fn() }));
vi.mock('scripts/settings/appSettings', () => ({ default: { get: () => '', maxChromecastBitrate: () => 0 } }));
vi.mock('scripts/settings/userSettings', () => ({ getSubtitleAppearanceSettings: () => ({}) }));
vi.mock('./castSenderApi', () => ({
    default: class {
        load() {
            return Promise.resolve();
        }
    }
}));

interface Message {
    command: string;
    options: Record<string, unknown>;
}

/** A connection to a receiver. It never tells that a message was sent, as in apps where quick messages lose their callbacks. */
class FakeSession {
    readonly media = [];
    readonly receiver = { friendlyName: 'TV' };
    readonly messages: Message[] = [];
    private onMessage?: (namespace: string, message: string) => void;
    private onUpdate?: (isAlive: boolean) => void;

    addMediaListener() {
        // Nothing plays.
    }

    addMessageListener(_namespace: string, listener: (namespace: string, message: string) => void) {
        this.onMessage = listener;
    }

    addUpdateListener(listener: (isAlive: boolean) => void) {
        this.onUpdate = listener;
    }

    sendMessage(_namespace: string, message: string) {
        this.messages.push(JSON.parse(message) as Message);
    }

    answer(state: string, error?: string) {
        this.onMessage!('', JSON.stringify({ type: 'discmenuchange', data: { State: state, Error: error } }));
    }

    end() {
        this.onUpdate!(false);
    }

    getCommands() {
        return this.messages.map(({ command }) => command);
    }
}

describe('ChromecastPlayer', () => {
    /** How long a receiver may take to answer. */
    const ANSWER_TIME = 10000;
    const disc = { Id: 'disc', ServerId: 'server', Name: 'Disc', Type: 'Movie', MediaType: 'Video', IsFolder: false, Overview: 'long' };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the plugin has no types
    let player: any;
    let onSession: (session: FakeSession) => void;

    /** Connects to a receiver. */
    const connect = () => {
        const session = new FakeSession();
        onSession(session);
        return session;
    };

    /** Connects to a receiver that can show disc menus. */
    const connectToNewReceiver = () => {
        const session = connect();
        session.answer('Closed');
        session.messages.length = 0;
        return session;
    };

    /** Gets the answer that is there now, if there is one. */
    const getSupport = async () => {
        const onAnswer = vi.fn();
        player.canShowDiscMenu().then(onAnswer);
        await vi.advanceTimersByTimeAsync(0);
        return onAnswer.mock.calls[0]?.[0];
    };

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.mocked(playbackManager.setActivePlayer).mockReset();
        vi.mocked(playbackManager.removeActivePlayer).mockReset();
        vi.stubGlobal('chrome', {
            cast: {
                isAvailable: true,
                ApiConfig: class {
                    constructor(_request: unknown, sessionListener: typeof onSession) {
                        onSession = sessionListener;
                    }
                },
                SessionRequest: class {},
                initialize: vi.fn()
            }
        });
        player = new ChromecastPlayer();
        await vi.advanceTimersByTimeAsync(0);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    describe('canShowDiscMenu', () => {
        it('should be false without a connection', async () => {
            expect(await getSupport()).toBe(false);
        });

        it('should be true once the receiver has answered', async () => {
            const session = connect();
            expect(session.getCommands()).toEqual([ 'Identify' ]);
            expect(await getSupport()).toBeUndefined();

            session.answer('Closed');
            expect(await getSupport()).toBe(true);
        });

        it('should answer those who ask as soon as the player changes', async () => {
            let support: Promise<boolean> | undefined;
            vi.mocked(playbackManager.setActivePlayer).mockImplementation(() => {
                support = player.canShowDiscMenu();
            });
            connect().answer('Closed');
            expect(await support).toBe(true);
        });

        it('should be false if the receiver stays silent', async () => {
            connect();
            await vi.advanceTimersByTimeAsync(ANSWER_TIME - 1);
            expect(await getSupport()).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            expect(await getSupport()).toBe(false);
        });

        it('should be true after a late answer', async () => {
            const session = connect();
            await vi.advanceTimersByTimeAsync(ANSWER_TIME);
            session.answer('Closed');
            expect(await getSupport()).toBe(true);
        });

        it('should be about the receiver of the current connection', async () => {
            connectToNewReceiver().end();
            expect(await getSupport()).toBe(false);

            const oldReceiver = connect();
            await vi.advanceTimersByTimeAsync(ANSWER_TIME);
            expect(await getSupport()).toBe(false);
            oldReceiver.end();

            connect();
            await vi.advanceTimersByTimeAsync(ANSWER_TIME / 2);
            const newReceiver = connect();
            newReceiver.answer('Closed');
            // The time of the connection before must not count for this one.
            await vi.advanceTimersByTimeAsync(ANSWER_TIME);
            expect(await getSupport()).toBe(true);
        });
    });

    describe('showDiscMenu', () => {
        it('should send the disc and the language', async () => {
            const session = connectToNewReceiver();
            await player.showDiscMenu({ items: [ disc ], language: 'de' });

            const { Overview, ...stub } = disc;
            expect(Overview).toBeDefined();
            expect(session.messages).toEqual([
                expect.objectContaining({ command: 'ShowDiscMenu', options: { items: [ stub ], language: 'de' }, accessToken: 'token' })
            ]);
        });

        it('should send nothing to a receiver that would play the disc instead', async () => {
            const session = connect();
            const failed = expect(player.showDiscMenu({ items: [ disc ] })).rejects.toThrow();
            await vi.advanceTimersByTimeAsync(ANSWER_TIME);
            await failed;
            expect(session.getCommands()).toEqual([ 'Identify' ]);
        });
    });

    describe('sendCommand', () => {
        const press = async (...names: string[]) => {
            for (const name of names) {
                player.sendCommand({ Name: name });
            }
            await vi.advanceTimersByTimeAsync(0);
        };

        it('should send the keys in order, without waiting for callbacks', async () => {
            const session = connectToNewReceiver();
            const keys = [ 'MoveUp', 'MoveDown', 'MoveLeft', 'MoveRight', 'Select' ];
            await press(...keys);
            expect(session.getCommands()).toEqual(keys);
            expect(session.messages[0].options).toEqual({});
        });

        it('should send nothing else', async () => {
            const session = connectToNewReceiver();
            await press('Back', 'GoHome', 'ShowDiscMenu', 'PlayNow');
            expect(session.messages).toEqual([]);
        });

        it('should not send keys to receivers that don\'t know them', async () => {
            const session = connect();
            await vi.advanceTimersByTimeAsync(ANSWER_TIME);
            await press('Select');
            expect(session.getCommands()).toEqual([ 'Identify' ]);
        });
    });

    it('should know whether a title leads back to a menu', () => {
        const session = connect();
        expect(player.isPlayingDiscTitle()).toBe(false);
        session.answer('Menu');
        expect(player.isPlayingDiscTitle()).toBe(false);
        session.answer('Title');
        expect(player.isPlayingDiscTitle()).toBe(true);

        session.end();
        expect(player.isPlayingDiscTitle()).toBe(false);
        connect().answer('Title');
        connect();
        expect(player.isPlayingDiscTitle()).toBe(false);
    });

    it('should have a remote ready for the menu before it stops a title', async () => {
        const session = connectToNewReceiver();
        vi.mocked(followDiscTitle).mockReset().mockImplementation(() => {
            expect(session.getCommands()).toEqual([]);
        });
        player.lastPlayerData = { NowPlayingItem: disc };
        session.answer('Title');
        await player.stop();
        expect(followDiscTitle).toHaveBeenCalledExactlyOnceWith(disc);
        expect(session.getCommands()).toEqual([ 'Stop' ]);

        // Now the remote stops the menu.
        session.answer('Menu');
        await player.stop();
        expect(followDiscTitle).toHaveBeenCalledTimes(1);
        expect(session.getCommands()).toEqual([ 'Stop', 'Stop' ]);
    });

    it('should tell what becomes of the menu', () => {
        const onChange = vi.fn();
        Events.on(player, 'discmenuchange', (_e, data) => onChange(data));
        const session = connect();
        session.answer('Menu');
        session.answer('Closed', 'Busy');
        expect(onChange.mock.calls.flat()).toEqual([ { State: 'Menu' }, { State: 'Closed', Error: 'Busy' } ]);
    });
});
