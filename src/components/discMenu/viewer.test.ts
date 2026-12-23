import { history } from 'RootAppRouter';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { playbackManager } from 'components/playback/playbackmanager';

import { getPage, getRemotePlayer, markPlace } from './viewer';

vi.mock('RootAppRouter', () => ({ history: { location: {} } }));
vi.mock('components/playback/playbackmanager', () => ({ playbackManager: { getCurrentPlayer: vi.fn() } }));

const tv = { isLocalPlayer: false };

beforeEach(() => {
    Object.assign(history.location, { pathname: '/details', search: '?id=disc', state: undefined });
    vi.mocked(playbackManager.getCurrentPlayer).mockReturnValue(null);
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

    it('should notice that videos play on another device now', () => {
        const hasMovedOn = markPlace();
        vi.mocked(playbackManager.getCurrentPlayer).mockReturnValue(tv);
        expect(hasMovedOn()).toBe(true);
    });
});
