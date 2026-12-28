import { history } from 'RootAppRouter';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { playbackManager } from 'components/playback/playbackmanager';
import { pluginManager } from 'components/pluginManager';

import { getPage, getRemotePlayer, isInSyncPlayGroup, markPlace } from './viewer';

const { isSyncPlayEnabled } = vi.hoisted(() => ({ isSyncPlayEnabled: vi.fn() }));

vi.mock('RootAppRouter', () => ({ history: { location: {} } }));
vi.mock('components/playback/playbackmanager', () => ({ playbackManager: { getCurrentPlayer: vi.fn(), playedVideos: 0 } }));
vi.mock('components/pluginManager', () => ({ pluginManager: { firstOfType: vi.fn() } }));

const tv = { isLocalPlayer: false };

beforeEach(() => {
    Object.assign(history.location, { pathname: '/details', search: '?id=disc', state: undefined });
    vi.mocked(playbackManager.getCurrentPlayer).mockReturnValue(null);
    vi.mocked(pluginManager.firstOfType).mockReturnValue({ instance: { Manager: { isSyncPlayEnabled } } });
    isSyncPlayEnabled.mockReturnValue(false);
});

describe('getPage', () => {
    it('should tell pages apart by their address', () => {
        expect(getPage()).toBe('/details?id=disc');
    });
});

describe('getRemotePlayer', () => {
    it('should only be the player of another device', () => {
        expect(getRemotePlayer()).toBeUndefined();
        vi.mocked(playbackManager.getCurrentPlayer).mockReturnValue({ isLocalPlayer: true });
        expect(getRemotePlayer()).toBeUndefined();
        vi.mocked(playbackManager.getCurrentPlayer).mockReturnValue(tv);
        expect(getRemotePlayer()).toBe(tv);
    });
});

describe('isInSyncPlayGroup', () => {
    it('should follow SyncPlay', () => {
        expect(isInSyncPlayGroup()).toBe(false);
        isSyncPlayEnabled.mockReturnValue(true);
        expect(isInSyncPlayGroup()).toBe(true);
    });

    it('should be false without SyncPlay', () => {
        vi.mocked(pluginManager.firstOfType).mockReturnValue(undefined);
        expect(isInSyncPlayGroup()).toBe(false);
    });
});

describe('markPlace', () => {
    it('should stay with the page while dialogs open and close on it', () => {
        const hasMovedOn = markPlace();
        expect(hasMovedOn()).toBe(false);
        Object.assign(history.location, { state: { dialogs: [ 'menu' ] } });
        expect(hasMovedOn()).toBe(false);
    });

    it.each([
        [ 'another page', { pathname: '/home', search: '' } ],
        [ 'the page of another item', { search: '?id=other' } ]
    ])('should notice that the viewer has gone to %s, and come back', (_where, location) => {
        const hasMovedOn = markPlace();
        Object.assign(history.location, location);
        expect(hasMovedOn()).toBe(true);

        Object.assign(history.location, { pathname: '/details', search: '?id=disc' });
        expect(hasMovedOn()).toBe(false);
    });

    it('should notice that something else plays above the page', () => {
        const hasMovedOn = markPlace();
        playbackManager.playedVideos++;
        expect(hasMovedOn()).toBe(true);
        expect(markPlace()()).toBe(false);
    });

    it('should notice that videos play on another device now', () => {
        const hasMovedOn = markPlace();
        vi.mocked(playbackManager.getCurrentPlayer).mockReturnValue(tv);
        expect(hasMovedOn()).toBe(true);
    });

    it('should notice that the viewer is in a SyncPlay group now', () => {
        const hasMovedOn = markPlace();
        isSyncPlayEnabled.mockReturnValue(true);
        expect(hasMovedOn()).toBe(true);
    });
});
