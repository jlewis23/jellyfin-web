import dialogHelper from 'components/dialogHelper/dialogHelper';
import globalize from 'lib/globalize';

/** A dialog that fills the screen with the menu of a disc, or with the remote control for one. */
export class MenuDialog {
    readonly element: HTMLElement;
    /** Whether the dialog closes or has closed, no matter how. Whatever happens to the menu after that doesn't count. */
    isClosing = false;
    /** Gives the focus back to the menu after a click beside everything in it. */
    onFocusLost?: () => void;

    /**
     * @param className The dialog's class.
     * @param html What is in the dialog.
     */
    constructor(className: string, html: string) {
        this.element = dialogHelper.createDialog({
            size: 'fullscreen',
            removeOnClose: true,
            scrollY: false,
            autoFocus: false,
            entryAnimation: 'fadein',
            // By default the dialog would shrink. The second click of a double click on the close button would go past it
            // then, which closes it again.
            exitAnimation: 'fadeout'
        });
        this.element.classList.add(className);
        this.element.setAttribute('role', 'dialog');
        this.element.setAttribute('aria-label', globalize.translate('DiscMenu'));
        this.element.innerHTML = html;

        // Without this, a click beside the buttons would take the focus out of the dialog, and the keyboard with it.
        this.element.tabIndex = -1;
        this.element.addEventListener('focus', () => this.onFocusLost?.());

        // The browser's back button closes the dialog, too.
        this.element.addEventListener('closing', () => {
            this.isClosing = true;
        });
    }

    /**
     * Opens the dialog.
     * @returns A promise that resolves once it has closed.
     */
    open(): Promise<unknown> {
        return dialogHelper.open(this.element);
    }

    /** Closes the dialog, but only once. Each further time would go back another page. */
    close() {
        if (!this.isClosing) {
            dialogHelper.close(this.element);
        }
    }
}
