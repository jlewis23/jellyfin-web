import { history } from 'RootAppRouter';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { appRouter } from 'components/router/appRouter';

import { PlayerPageWatcher } from './playerPage';

vi.mock('RootAppRouter', () => ({ history: { location: { pathname: '/details' } } }));
vi.mock('components/router/appRouter', () => ({ appRouter: { back: vi.fn() } }));

describe('PlayerPageWatcher', () => {
    let watcher: PlayerPageWatcher;

    const goTo = (pathname: string) => {
        history.location.pathname = pathname;
    };

    const show = () => document.body.dispatchEvent(new CustomEvent('viewshow', { bubbles: true }));

    const waitUntilClosed = () => {
        const onClosed = vi.fn();
        void watcher.waitUntilClosed().then(onClosed);
        return onClosed;
    };

    beforeEach(() => {
        goTo('/details');
        vi.mocked(appRouter.back).mockReset();
        watcher = new PlayerPageWatcher();
    });

    afterEach(() => {
        watcher.stop();
    });

    it('should not wait if the player page never opened', async () => {
        const onClosed = waitUntilClosed();
        await Promise.resolve();
        expect(onClosed).toHaveBeenCalled();
    });

    it('should wait until the next page shows, not just for its address', async () => {
        goTo('/video');
        show();
        const onClosed = waitUntilClosed();

        goTo('/details');
        await Promise.resolve();
        expect(onClosed).not.toHaveBeenCalled();

        show();
        await Promise.resolve();
        expect(onClosed).toHaveBeenCalled();
        // The page does that by itself.
        expect(appRouter.back).not.toHaveBeenCalled();
    });

    it('should go back from the player page if it has yet to show', async () => {
        goTo('/video');
        const onClosed = waitUntilClosed();
        expect(appRouter.back).not.toHaveBeenCalled();

        show();
        await Promise.resolve();
        expect(appRouter.back).toHaveBeenCalledTimes(1);
        expect(onClosed).not.toHaveBeenCalled();

        goTo('/details');
        show();
        await Promise.resolve();
        expect(onClosed).toHaveBeenCalled();
    });

    it('should not wait if the next page already shows', async () => {
        goTo('/video');
        show();
        goTo('/details');
        show();

        const onClosed = waitUntilClosed();
        await Promise.resolve();
        expect(onClosed).toHaveBeenCalled();
    });
});
