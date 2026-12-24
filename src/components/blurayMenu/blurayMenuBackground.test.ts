/* eslint-disable @typescript-eslint/naming-convention -- hls.js and browsers use these names */
import type { Api } from '@jellyfin/sdk';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import loading from 'components/loading/loading';

import { BlurayMenuBackground } from './blurayMenuBackground';

const { players } = vi.hoisted(() => ({
    players: [] as { fail: (type: string, fatal: boolean) => void, startLoad: (position: number) => void, recoverMediaError: () => void, destroy: () => void }[]
}));

vi.mock('@jellyfin/sdk/lib/utils/api/media-info-api', () => ({
    getMediaInfoApi: () => ({
        getPostedPlaybackInfo: () => Promise.resolve({
            data: { PlaySessionId: 'session', MediaSources: [ { Id: 'menu', TranscodingUrl: '/video' } ] }
        })
    })
}));
vi.mock('@jellyfin/sdk/lib/utils/api/system-api', () => ({
    getSystemApi: () => ({ getEndpointInfo: () => Promise.resolve({ data: { IsInNetwork: true } }) })
}));
vi.mock('components/htmlMediaHelper', () => {
    class HlsPlayer {
        static readonly Events = { ERROR: 'hlsError' };
        static readonly ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' };
        readonly startLoad = vi.fn();
        readonly recoverMediaError = vi.fn();
        readonly destroy = vi.fn();
        readonly loadSource = vi.fn();
        readonly attachMedia = vi.fn();
        fail!: (type: string, fatal: boolean) => void;

        constructor() {
            players.push(this);
        }

        on(_event: string, listener: (event: string, data: unknown) => void) {
            this.fail = (type, fatal) => listener('hlsError', { type, fatal, details: 'details' });
        }
    }

    return { enableHlsJsPlayer: () => true, getSavedVolume: () => 1, requireHlsPlayer: () => Promise.resolve(HlsPlayer) };
});
vi.mock('components/loading/loading', () => ({ default: { hide: vi.fn() } }));
vi.mock('lib/jellyfin-apiclient', () => ({ ServerConnections: {} }));
vi.mock('scripts/settings/appSettings', () => ({
    default: { enableAutomaticBitrateDetection: () => false, maxStreamingBitrate: () => 1 }
}));
vi.mock('utils/bitrateTest', () => ({ detectBitrate: () => Promise.resolve(1) }));

describe('BlurayMenuBackground', () => {
    const video = { Number: 1, MediaSourceId: 'menu', RunTimeTicks: 10, StartPositionTicks: 0, IsTitle: false };
    const request = vi.fn(() => Promise.resolve({}));
    let element: HTMLVideoElement;
    let background: BlurayMenuBackground;

    beforeEach(async () => {
        players.length = 0;
        element = document.createElement('video');
        element.play = vi.fn(() => Promise.resolve());
        element.load = vi.fn();
        background = new BlurayMenuBackground(element, { Id: 'item' } as BaseItemDto, {
            deviceInfo: { id: 'device' },
            axiosInstance: { request },
            getUri: (url: string, params?: Record<string, string>) => `${url}?${new URLSearchParams(params)}`
        } as unknown as Api);
        await background.play(video);
        vi.mocked(loading.hide).mockReset();
        vi.mocked(element.play).mockReset().mockResolvedValue(undefined);
    });

    it('should show the menu while the video is tried again', () => {
        players[0].fail('networkError', false);

        expect(loading.hide).toHaveBeenCalled();
        expect(players[0].startLoad).not.toHaveBeenCalled();
    });

    it('should go on after errors that stopped the video', () => {
        players[0].fail('networkError', true);
        expect(players[0].startLoad).toHaveBeenCalledTimes(1);

        players[0].fail('mediaError', true);
        expect(players[0].recoverMediaError).toHaveBeenCalledTimes(1);
        expect(element.play).toHaveBeenCalledTimes(1);
        expect(loading.hide).toHaveBeenCalledTimes(2);
    });

    it('should go on from where the video was, or was to start', async () => {
        background.stop();
        await background.play({ ...video, StartPositionTicks: 600_000_000 });
        players[1].fail('networkError', true);
        expect(players[1].startLoad).toHaveBeenLastCalledWith(60);

        Object.defineProperty(element, 'currentTime', { value: 75 });
        players[1].fail('networkError', true);
        expect(players[1].startLoad).toHaveBeenLastCalledWith(75);
    });

    it('should give up after a few errors, but try again for the next video', async () => {
        for (let i = 0; i < 4; i++) {
            players[0].fail('networkError', true);
        }

        expect(players[0].startLoad).toHaveBeenCalledTimes(3);
        expect(players[0].destroy).toHaveBeenCalled();
        expect(request).toHaveBeenCalledWith(expect.objectContaining({
            method: 'DELETE',
            url: 'Videos/ActiveEncodings?deviceId=device&playSessionId=session'
        }));

        await background.play({ ...video, Number: 2 });
        expect(players).toHaveLength(2);
    });

    it('should show the menu if the browser can\'t play the video', () => {
        Object.defineProperty(element, 'error', { value: { code: 3, MEDIA_ERR_ABORTED: 1 } });
        element.dispatchEvent(new Event('error'));

        expect(loading.hide).toHaveBeenCalled();
        expect(players[0].recoverMediaError).toHaveBeenCalledTimes(1);
    });

    describe('if the browser only allows sound after a click', () => {
        const refuse = () => vi.mocked(element.play).mockRejectedValueOnce(new DOMException('no click yet', 'NotAllowedError'));

        beforeEach(async () => {
            refuse();
            background.stop();
            await background.play(video);
        });

        it('should play without sound, until the viewer presses something', () => {
            expect(element.muted).toBe(true);
            Object.defineProperty(element, 'paused', { value: false });
            background.allowSound();
            expect(element.muted).toBe(false);
            expect(element.play).toHaveBeenCalledTimes(2);
        });

        it('should go on without sound if that doesn\'t count', async () => {
            // Browsers stop the video then.
            refuse();
            background.allowSound();
            await vi.waitFor(() => expect(element.play).toHaveBeenCalledTimes(4));
            expect(element.muted).toBe(true);
        });
    });

    it('should leave the sound alone otherwise', () => {
        background.allowSound();
        expect(element.play).not.toHaveBeenCalled();
    });

    it('should not take a change of videos for an error', () => {
        Object.defineProperty(element, 'error', { value: { code: 1, MEDIA_ERR_ABORTED: 1 } });
        element.dispatchEvent(new Event('error'));

        expect(players[0].recoverMediaError).not.toHaveBeenCalled();
    });
});

/* eslint-enable @typescript-eslint/naming-convention */
