import type { Api } from '@jellyfin/sdk';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import type { DeviceProfile } from '@jellyfin/sdk/lib/generated-client/models/device-profile';
import { DlnaProfileType } from '@jellyfin/sdk/lib/generated-client/models/dlna-profile-type';
import { EncodingContext } from '@jellyfin/sdk/lib/generated-client/models/encoding-context';
import { MediaStreamProtocol } from '@jellyfin/sdk/lib/generated-client/models/media-stream-protocol';
import { getMediaInfoApi } from '@jellyfin/sdk/lib/utils/api/media-info-api';
import { getSystemApi } from '@jellyfin/sdk/lib/utils/api/system-api';
import type Hls from 'hls.js';

import { sendRequest } from 'components/discMenu/discMenuApi';
import { enableHlsJsPlayer, getSavedVolume, requireHlsPlayer } from 'components/htmlMediaHelper';
import loading from 'components/loading/loading';
import appSettings from 'scripts/settings/appSettings';
import { detectBitrate } from 'utils/bitrateTest';

import type { BlurayMenuVideo } from './blurayMenuMessages';

const TICKS_PER_SECOND = 10_000_000;

/** How often to go on after an error that stopped the video. hls.js tries a few times by itself before each. */
const MAX_RECOVERIES = 3;

/** Every browser plays this. */
const DEVICE_PROFILE: DeviceProfile = {
    TranscodingProfiles: [{
        Type: DlnaProfileType.Video,
        Context: EncodingContext.Streaming,
        Protocol: MediaStreamProtocol.Hls,
        Container: 'ts',
        VideoCodec: 'h264',
        AudioCodec: 'aac',
        MaxAudioChannels: '2',
        MinSegments: 1
    }],
    DirectPlayProfiles: [],
    ContainerProfiles: [],
    CodecProfiles: [],
    SubtitleProfiles: []
};

/** Plays the videos that are part of a Blu-ray menu, such as its moving background and music. */
export class BlurayMenuBackground {
    private readonly element: HTMLVideoElement;
    private readonly item: BaseItemDto;
    private readonly api: Api;
    private hls?: Hls;
    private video?: BlurayMenuVideo;
    private playSessionId?: string | null;
    private recoveries = 0;
    /** Whether the browser only plays without sound, as long as the viewer hasn't pressed anything. */
    private isSilenced = false;

    constructor(element: HTMLVideoElement, item: BaseItemDto, api: Api) {
        this.element = element;
        this.item = item;
        this.api = api;
        element.volume = Number(getSavedVolume());
        element.addEventListener('playing', () => loading.hide());
        element.addEventListener('error', () => {
            // Going on to another video can count as an error, too.
            const { error } = element;
            if (error && error.code !== error.MEDIA_ERR_ABORTED) {
                this.recover(true);
            }
        });
        element.addEventListener('ended', () => {
            if (this.video?.LoopPositionTicks != null) {
                element.currentTime = this.video.LoopPositionTicks / TICKS_PER_SECOND;
                void this.start();
            }
        });
    }

    /**
     * Plays a video instead of the current one.
     * @param video The video.
     */
    async play(video: BlurayMenuVideo) {
        const position = video.StartPositionTicks / TICKS_PER_SECOND;
        if (this.playSessionId && this.video?.MediaSourceId === video.MediaSourceId) {
            this.video = video;
            this.element.currentTime = position;
            await this.start();
            return;
        }

        this.stop();
        this.video = video;
        const maxBitrate = await this.getMaxBitrate();
        const { data } = await getMediaInfoApi(this.api).getPostedPlaybackInfo({
            itemId: this.item.Id!,
            playbackInfoDto: {
                MediaSourceId: video.MediaSourceId,
                StartTimeTicks: video.StartPositionTicks,
                MaxStreamingBitrate: maxBitrate,
                SubtitleStreamIndex: -1,
                DeviceProfile: DEVICE_PROFILE
            }
        });
        const url = data.MediaSources?.find(source => source.Id === video.MediaSourceId)?.TranscodingUrl;
        if (!url) {
            throw new Error(`The server can't play media source ${video.MediaSourceId}`);
        }

        const HlsPlayer = await requireHlsPlayer();
        if (this.video !== video) {
            // The menu went on to another one meanwhile.
            return;
        }

        this.playSessionId = data.PlaySessionId;
        if (enableHlsJsPlayer(video.RunTimeTicks, 'Video')) {
            this.recoveries = 0;
            this.hls = new HlsPlayer({ startPosition: position, manifestLoadingTimeOut: 20_000 });
            this.hls.on(HlsPlayer.Events.ERROR, (_e, { type, details, fatal }) => {
                console.warn('[blurayMenu] the background has an error', details, fatal);
                if (fatal) {
                    this.recover(type === HlsPlayer.ErrorTypes.MEDIA_ERROR);
                } else {
                    // The viewer can use the menu while hls.js tries again.
                    loading.hide();
                }
            });
            this.hls.loadSource(this.api.getUri(url));
            this.hls.attachMedia(this.element);
        } else {
            this.element.src = this.api.getUri(url);
            this.element.currentTime = position;
        }

        await this.start();
    }

    /** Turns the sound on, now that the viewer has pressed something. */
    allowSound() {
        if (!this.isSilenced) {
            return;
        }

        this.isSilenced = false;
        this.element.muted = false;
        if (this.element.paused && !this.element.ended) {
            // This didn't count for the browser, so it has stopped the video.
            void this.start();
        }
    }

    /** Stops the video, and the server's work on it. */
    stop() {
        this.video = undefined;
        this.hls?.destroy();
        this.hls = undefined;
        this.element.removeAttribute('src');
        this.element.load();

        if (this.playSessionId) {
            sendRequest(this.api, 'DELETE', 'Videos/ActiveEncodings', {
                deviceId: this.api.deviceInfo.id,
                playSessionId: this.playSessionId
            }).catch((err: unknown) => {
                console.debug('[blurayMenu] failed to stop the encoding', err);
            });
            this.playSessionId = undefined;
        }
    }

    /**
     * Goes on after an error that stopped the video, if possible. The menu works without it, too.
     * @param isMediaError Whether the browser couldn't play it, rather than that it didn't arrive.
     */
    private recover(isMediaError: boolean) {
        loading.hide();
        if (!this.hls) {
            return;
        }

        if (++this.recoveries > MAX_RECOVERIES) {
            console.error('[blurayMenu] gave up on the background');
            this.stop();
        } else if (isMediaError) {
            this.hls.recoverMediaError();
            void this.start();
        } else {
            // Without a position, a video that has yet to start would do so at its very beginning.
            this.hls.startLoad(this.element.currentTime || this.video!.StartPositionTicks / TICKS_PER_SECOND);
        }
    }

    /** Finds the quality that the viewer chose, or that the connection allows. */
    private async getMaxBitrate(): Promise<number> {
        const { data: { IsInNetwork: isInNetwork } } = await getSystemApi(this.api).getEndpointInfo();
        return appSettings.enableAutomaticBitrateDetection(isInNetwork, 'Video') ?
            detectBitrate(this.api, false) :
            appSettings.maxStreamingBitrate(isInNetwork, 'Video');
    }

    private async start() {
        try {
            await this.element.play();
        } catch (err) {
            if ((err as DOMException).name !== 'NotAllowedError') {
                // Another video took its place, or it can't be played, which the element reports.
                return;
            }

            // Browsers may only allow sound after a click on the page.
            this.isSilenced = true;
            this.element.muted = true;
            await this.element.play().catch(() => loading.hide());
        }
    }
}
