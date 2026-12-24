/* eslint-disable compat/compat -- isBlurayMenuSupported checks for these */
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { AxiosError, type AxiosResponse } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import dialogHelper from 'components/dialogHelper/dialogHelper';
import { type DiscTitleResult, playDiscTitle } from 'components/discMenu/discTitle';
import { markPlace } from 'components/discMenu/viewer';
import loading from 'components/loading/loading';
import toast from 'components/toast/toast';

import { BlurayMenuPlayer } from './blurayMenu';

const { request, playBackground, allowSound, dialogs } = vi.hoisted(() => ({
    request: vi.fn(),
    playBackground: vi.fn(),
    allowSound: vi.fn(),
    dialogs: [] as HTMLElement[]
}));

vi.mock('components/dialogHelper/dialogHelper', () => ({
    default: {
        createDialog: () => {
            const dlg = document.createElement('div');
            dialogs.push(dlg);
            return dlg;
        },
        open: (dlg: HTMLElement) => new Promise(resolve => {
            dlg.addEventListener('close', resolve);
        }),
        // As the real one, this tells at once that the dialog closes.
        close: vi.fn((dlg: HTMLElement) => {
            dlg.dispatchEvent(new CustomEvent('closing'));
            dlg.dispatchEvent(new CustomEvent('close'));
        })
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
vi.mock('scripts/inputManager', () => ({ default: { on: vi.fn(), off: vi.fn(), notify: vi.fn() } }));
vi.mock('./blurayMenuBackground', () => ({
    BlurayMenuBackground: class {
        play = playBackground;
        allowSound = allowSound;
        stop = () => undefined;
    }
}));

/**
 * A server that runs a disc's menu. Like the real one, it repeats the last video or error, and the picture, for every new
 * connection.
 */
class FakeServer {
    hasMenu = true;
    isReachable = true;
    connections = 0;
    private readonly encoder = new TextEncoder();
    private controller?: ReadableStreamDefaultController<Uint8Array>;
    private shown?: Uint8Array;
    private picture?: Uint8Array;
    private number = 0;

    readonly fetch = (_url: string, { signal }: { signal: AbortSignal }) => {
        if (!this.isReachable) {
            return Promise.reject(new TypeError('Failed to fetch'));
        }
        if (!this.hasMenu) {
            return Promise.resolve({ ok: false, status: 404 });
        }

        this.connections++;
        const body = new ReadableStream<Uint8Array>({
            start: controller => {
                this.controller = controller;
                signal.addEventListener('abort', () => controller.error(signal.reason));
                for (const message of [ this.shown, this.picture ]) {
                    if (message) {
                        controller.enqueue(message);
                    }
                }
            }
        });
        return Promise.resolve({ ok: true, status: 200, body });
    };

    showVideo(video: { MediaSourceId: string, IsTitle: boolean }) {
        this.show('V', JSON.stringify({ ...video, Number: ++this.number }));
    }

    showError() {
        this.show('E', 'why');
    }

    showPicture() {
        this.picture = this.createMessage('O', '\0\0\0\0png');
        this.controller!.enqueue(this.picture);
    }

    keepAlive() {
        this.controller!.enqueue(this.createMessage('K', ''));
    }

    disconnect() {
        this.controller!.error(new TypeError('network error'));
    }

    private show(type: string, text: string) {
        this.shown = this.createMessage(type, text);
        this.controller?.enqueue(this.shown);
    }

    private createMessage(type: string, text: string) {
        const content = this.encoder.encode(text);
        const message = new Uint8Array(5 + content.length);
        message[0] = type.charCodeAt(0);
        new DataView(message.buffer).setUint32(1, content.length, true);
        message.set(content, 5);
        return message;
    }
}

describe('BlurayMenuPlayer', () => {
    const movie = { MediaSourceId: 'movie', IsTitle: true };
    const menu = { MediaSourceId: 'menu', IsTitle: false };
    const context = { clearRect: vi.fn(), drawImage: vi.fn() };
    const decode = vi.fn();
    let server: FakeServer;

    /** Opens a disc, shows what is on it and closes it, as showDiscMenu does. */
    const play = async () => {
        const player = new BlurayMenuPlayer({ Id: 'item' } as BaseItemDto);
        await player.open();
        await player.run();
        player.close();
    };

    /** Runs a disc that shows these videos: first some at once, and then more whenever a title ends or is left. */
    const run = async (...steps: { MediaSourceId: string, IsTitle: boolean }[][]) => {
        const show = () => {
            for (const video of steps.shift() ?? []) {
                server.showVideo(video);
            }
        };

        request.mockImplementation(({ url }: { url: string }) => {
            if (/\/(Menu|TitleEnded)\?/.test(url)) {
                show();
            }
            return Promise.resolve({ data: { SessionId: 'session' } });
        });
        const shown = play();
        show();
        await shown;
    };

    /** Opens the menu and lets it run by itself. */
    const open = async (...videos: { MediaSourceId: string, IsTitle: boolean }[]) => {
        vi.useFakeTimers();
        const onEnd = vi.fn();
        void run(videos).then(onEnd);
        await vi.advanceTimersByTimeAsync(0);
        return onEnd;
    };

    const press = async (key: string, repeat = false) => {
        dialogs.at(-1)!.dispatchEvent(new KeyboardEvent('keydown', { key, repeat }));
        await vi.advanceTimersByTimeAsync(0);
    };

    const getRequests = (method: string) => request.mock.calls.map(([ config ]) => config).filter(r => r.method === method).map(r => r.url);

    beforeEach(() => {
        server = new FakeServer();
        vi.stubGlobal('fetch', server.fetch);
        vi.stubGlobal('createImageBitmap', decode);
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as RenderingContext);
        for (const mock of [ playDiscTitle, toast, request, playBackground, allowSound, decode, context.drawImage ]) {
            vi.mocked(mock).mockReset();
        }
        vi.mocked(markPlace).mockReset().mockReturnValue(() => false);
        playBackground.mockResolvedValue(undefined);
        decode.mockResolvedValue({ width: 1, height: 1, close: () => undefined });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('should stop if the viewer leaves a title of a disc without a menu', async () => {
        vi.mocked(playDiscTitle).mockResolvedValue({ hasEnded: false, positionTicks: 5 });
        await run([ movie ], [ movie ]);

        expect(playDiscTitle).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'DELETE' }));
    });

    it('should play a title again if its menu showed in between', async () => {
        vi.mocked(playDiscTitle)
            .mockResolvedValueOnce({ hasEnded: false, positionTicks: 5 })
            .mockResolvedValueOnce(null);
        await run([ menu, movie ], [ menu, movie ]);

        expect(playDiscTitle).toHaveBeenCalledTimes(2);
    });

    it('should play a title that the disc repeats after its end', async () => {
        vi.mocked(playDiscTitle)
            .mockResolvedValueOnce({ hasEnded: true, positionTicks: 9 })
            .mockResolvedValueOnce(null);
        await run([ movie ], [ movie ]);

        expect(playDiscTitle).toHaveBeenCalledTimes(2);
    });

    it('should tell the disc the viewer\'s language, and how titles ended', async () => {
        vi.mocked(playDiscTitle)
            .mockResolvedValueOnce({ hasEnded: true, positionTicks: 9 })
            .mockResolvedValueOnce({ hasEnded: false, positionTicks: 5 })
            .mockResolvedValueOnce(null);
        await run([ movie ], [ menu, movie ], [ menu, movie ]);

        expect(getRequests('POST')).toEqual([
            'Videos/item/BlurayMenu?language=de',
            'BlurayMenus/session/TitleEnded?number=1',
            'BlurayMenus/session/Menu?number=3&positionTicks=5'
        ]);
    });

    it('should show nothing of its own until the menu\'s video starts', async () => {
        await open(menu);
        expect(dialogs.at(-1)!.querySelector('video')!.poster).toMatch(/^data:image/);
    });

    it('should go on after a network failure', async () => {
        const onEnd = await open(menu);
        server.disconnect();
        server.isReachable = false;
        await vi.advanceTimersByTimeAsync(20_000);
        server.isReachable = true;
        await vi.advanceTimersByTimeAsync(2000);

        // The video that it repeats is still playing.
        expect(server.connections).toBe(2);
        expect(playBackground).toHaveBeenCalledTimes(1);

        server.showVideo(menu);
        await vi.advanceTimersByTimeAsync(0);
        expect(playBackground).toHaveBeenCalledTimes(2);
        expect(onEnd).not.toHaveBeenCalled();
        expect(toast).not.toHaveBeenCalled();
    });

    it('should not start a title again that is repeated after a network failure', async () => {
        vi.mocked(playDiscTitle).mockResolvedValueOnce({ hasEnded: true, positionTicks: 9 });
        await open(movie);
        server.disconnect();
        await vi.advanceTimersByTimeAsync(2000);

        expect(server.connections).toBe(2);
        expect(playDiscTitle).toHaveBeenCalledTimes(1);
    });

    it('should notice a connection that has gone silent', async () => {
        await open(menu);
        await vi.advanceTimersByTimeAsync(30_000);
        server.keepAlive();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(server.connections).toBe(1);

        await vi.advanceTimersByTimeAsync(12_000);
        expect(server.connections).toBe(2);
    });

    it('should get the picture again if it can\'t be drawn', async () => {
        const onEnd = await open(menu);
        decode.mockRejectedValueOnce(new Error('out of memory'));
        server.showPicture();
        await vi.advanceTimersByTimeAsync(5000);

        expect(server.connections).toBe(2);
        expect(context.drawImage).toHaveBeenCalledTimes(1);
        expect(onEnd).not.toHaveBeenCalled();
    });

    it('should close if the picture still can\'t be drawn', async () => {
        const onEnd = await open(menu);
        decode.mockRejectedValue(new Error('out of memory'));
        server.showPicture();
        await vi.advanceTimersByTimeAsync(60_000);

        expect(server.connections).toBe(4);
        expect(toast).toHaveBeenCalledExactlyOnceWith('ErrorDefault');
        expect(onEnd).toHaveBeenCalled();
    });

    it('should close once the menu has ended', async () => {
        const onEnd = await open(menu);
        server.hasMenu = false;
        server.disconnect();
        await vi.advanceTimersByTimeAsync(2000);

        expect(toast).toHaveBeenCalledExactlyOnceWith('ErrorDefault');
        expect(onEnd).toHaveBeenCalled();
    });

    it('should close if the server stays away', async () => {
        const onEnd = await open(menu);
        server.isReachable = false;
        server.disconnect();
        await vi.advanceTimersByTimeAsync(29_000);
        expect(onEnd).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(5000);
        expect(toast).toHaveBeenCalledExactlyOnceWith('ErrorDefault');
        expect(onEnd).toHaveBeenCalled();
    });

    describe('without a connection during a title', () => {
        let onEnd: ReturnType<typeof vi.fn>;
        let endTitle: (result: DiscTitleResult) => void;

        beforeEach(async () => {
            vi.mocked(playDiscTitle).mockReturnValueOnce(new Promise(resolve => {
                endTitle = resolve;
            }));
            onEnd = await open(movie);
            server.isReachable = false;
            server.disconnect();
            await vi.advanceTimersByTimeAsync(3_600_000);
        });

        it('should still have the menu once the device is back', async () => {
            server.isReachable = true;
            await vi.advanceTimersByTimeAsync(5000);
            expect(server.connections).toBe(2);

            endTitle({ hasEnded: false, positionTicks: 5 });
            server.showVideo(menu);
            await vi.advanceTimersByTimeAsync(0);

            expect(playBackground).toHaveBeenCalledTimes(1);
            expect(toast).not.toHaveBeenCalled();
            expect(onEnd).not.toHaveBeenCalled();
        });

        it('should wait for the server as long as in any menu once the title is over', async () => {
            endTitle({ hasEnded: true, positionTicks: 9 });
            await vi.advanceTimersByTimeAsync(29_000);
            expect(onEnd).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(8000);
            expect(toast).toHaveBeenCalledExactlyOnceWith('ErrorDefault');
            expect(onEnd).toHaveBeenCalled();
        });
    });

    it('should tell about a video that can\'t be shown, and stay open', async () => {
        const onEnd = await open();
        server.showError();
        server.disconnect();
        await vi.advanceTimersByTimeAsync(2000);

        expect(server.connections).toBe(2);
        expect(toast).toHaveBeenCalledExactlyOnceWith('PlaybackError.SERVER_ERROR');
        expect(onEnd).not.toHaveBeenCalled();

        server.showVideo(menu);
        await vi.advanceTimersByTimeAsync(0);
        expect(playBackground).toHaveBeenCalledTimes(1);
    });

    it('should not fall behind a key that is held down', async () => {
        await open(menu);
        let answer: () => void;
        request.mockImplementation(() => new Promise(resolve => {
            answer = () => resolve({ data: {} });
        }));
        await press('ArrowDown');
        await press('ArrowDown', true);
        await press('ArrowDown', true);
        await press('Enter');
        expect(getRequests('POST').filter(url => url.includes('/Keys/'))).toHaveLength(1);

        for (let i = 0; i < 4; i++) {
            answer!();
            await vi.advanceTimersByTimeAsync(0);
        }
        await press('ArrowDown', true);
        expect(getRequests('POST').filter(url => url.includes('/Keys/')).map(url => url.match(/Keys\/(\w+)/)![1])).toEqual([ 'Down', 'Enter', 'Down' ]);
        expect(allowSound).toHaveBeenCalledTimes(3);
        await press('Escape');
    });

    it('should show a menu that only draws', async () => {
        await open();
        vi.mocked(loading.hide).mockReset();
        server.showPicture();
        await vi.advanceTimersByTimeAsync(0);
        expect(loading.hide).toHaveBeenCalled();
        await press('Escape');
    });

    it('should keep the keyboard after a click beside the picture', async () => {
        await open(menu);
        const dlg = dialogs.at(-1)!;
        document.body.append(dlg);
        dlg.focus();
        expect(document.activeElement?.className).toBe('blurayMenu-screen');
        // Pages take the focus from elements that can't have it with the keys of a TV remote.
        expect((document.activeElement as HTMLElement).tabIndex).toBe(0);
        await press('Escape');
        dlg.remove();
    });

    it('should leave out a key that doesn\'t arrive', async () => {
        const onEnd = await open(menu);
        request.mockRejectedValueOnce(new AxiosError('Network Error'));
        await press('ArrowUp');
        await press('Enter');

        expect(getRequests('POST').slice(1)).toEqual([ 'BlurayMenus/session/Keys/Up?', 'BlurayMenus/session/Keys/Enter?' ]);
        expect(onEnd).not.toHaveBeenCalled();
    });

    it('should close if a key arrives after the menu has ended', async () => {
        const onEnd = await open(menu);
        request.mockRejectedValueOnce(new AxiosError('failed', undefined, undefined, undefined, { status: 404 } as AxiosResponse));
        await press('ArrowUp');

        expect(onEnd).toHaveBeenCalled();
    });

    it('should try again until the server knows that a title has ended', async () => {
        vi.mocked(playDiscTitle).mockImplementationOnce(() => {
            request.mockRejectedValueOnce(new AxiosError('Network Error')).mockRejectedValueOnce(new AxiosError('timeout'));
            return Promise.resolve({ hasEnded: true, positionTicks: 9 });
        });
        const onEnd = await open(movie);
        await vi.advanceTimersByTimeAsync(5000);

        expect(getRequests('POST').slice(1)).toEqual(Array(3).fill('BlurayMenus/session/TitleEnded?number=1'));
        expect(onEnd).not.toHaveBeenCalled();
    });

    it('should not start a title that arrives while the viewer closes the menu', async () => {
        const onEnd = await open(menu);
        vi.mocked(dialogHelper.close).mockClear().mockImplementationOnce(dlg => {
            dlg.dispatchEvent(new CustomEvent('closing'));
            setTimeout(() => dlg.dispatchEvent(new CustomEvent('close')), 200);
        });
        await press('Escape');
        server.showVideo(movie);
        await press('Escape');
        await vi.advanceTimersByTimeAsync(200);

        expect(dialogHelper.close).toHaveBeenCalledTimes(1);
        expect(playDiscTitle).not.toHaveBeenCalled();
        expect(onEnd).toHaveBeenCalled();
        expect(getRequests('DELETE')).toHaveLength(1);
    });

    it('should not start a title that arrives while the browser\'s back button closes the menu', async () => {
        const onEnd = await open(menu);
        const dlg = dialogs.at(-1)!;
        dlg.dispatchEvent(new CustomEvent('closing'));
        server.showVideo(movie);
        await vi.advanceTimersByTimeAsync(200);
        dlg.dispatchEvent(new CustomEvent('close'));
        await vi.advanceTimersByTimeAsync(0);

        expect(playDiscTitle).not.toHaveBeenCalled();
        expect(onEnd).toHaveBeenCalled();
    });

    it('should not start a title after the viewer has moved on', async () => {
        vi.mocked(markPlace).mockReturnValue(() => true);
        const onEnd = await open(menu);
        server.showVideo(movie);
        await vi.advanceTimersByTimeAsync(0);

        expect(playDiscTitle).not.toHaveBeenCalled();
        expect(onEnd).toHaveBeenCalled();
    });
});

/* eslint-enable compat/compat */
