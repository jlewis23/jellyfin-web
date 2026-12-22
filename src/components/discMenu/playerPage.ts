import { history } from 'RootAppRouter';

const isPlayerPage = () => history.location.pathname === '/video';

/** Follows the player's page while a title plays. */
export class PlayerPageWatcher {
    private isShown = false;
    private onClose?: () => void;

    constructor() {
        document.addEventListener('viewshow', this.onPageShow);
    }

    private readonly onPageShow = () => {
        this.isShown = isPlayerPage();
        if (!this.isShown) {
            this.onClose?.();
        }
    };

    /**
     * Waits until another page shows instead of the player's, if that was open at all.
     * Pages take the focus when they show, so a menu that opened any earlier would lose it.
     * @returns A promise that resolves then.
     */
    waitUntilClosed(): Promise<void> {
        if (!this.isShown && !isPlayerPage()) {
            return Promise.resolve();
        }

        return new Promise(resolve => {
            this.onClose = resolve;
        });
    }

    stop() {
        document.removeEventListener('viewshow', this.onPageShow);
    }
}
