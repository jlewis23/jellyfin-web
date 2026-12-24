import globalize from 'lib/globalize';
import inputManager from 'scripts/inputManager';

import 'elements/emby-button/paper-icon-button-light';
import './menuKeys.scss';

/** The keys that menus of discs know. */
export type MenuKey = 'Up' | 'Down' | 'Left' | 'Right' | 'Enter';

const KEYBOARD_KEYS: Record<string, MenuKey> = {
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Enter: 'Enter',
    GamepadA: 'Enter'
};

/** Remote controls and gamepads. */
const COMMAND_KEYS: Record<string, MenuKey> = {
    up: 'Up',
    down: 'Down',
    left: 'Left',
    right: 'Right',
    select: 'Enter'
};

const createButton = (className: string, icon: string, label: string) => `
    <button type="button" is="paper-icon-button-light" class="${className} autoSize" title="${label}" aria-label="${label}">
        <span class="material-icons ${icon}" aria-hidden="true"></span>
    </button>`;

/**
 * Creates the buttons for a menu's dialog: the keys, and one that closes the menu.
 * @returns Their HTML.
 */
export const getMenuButtonsHtml = () => `
    ${createButton('menuKeys-close', 'close', globalize.translate('ButtonClose'))}
    <div class="menuKeys-pad">
        ${createButton('menuKeys-keyUp', 'keyboard_arrow_up', globalize.translate('Up'))}
        ${createButton('menuKeys-keyLeft', 'keyboard_arrow_left', globalize.translate('ButtonArrowLeft'))}
        ${createButton('menuKeys-keyEnter', 'radio_button_checked', globalize.translate('ButtonOk'))}
        ${createButton('menuKeys-keyRight', 'keyboard_arrow_right', globalize.translate('ButtonArrowRight'))}
        ${createButton('menuKeys-keyDown', 'keyboard_arrow_down', globalize.translate('Down'))}
    </div>`;

/**
 * Listens to a keyboard, remote controls, gamepads and the buttons in a menu's dialog.
 * @param dlg The dialog, with the buttons of getMenuButtonsHtml in it.
 * @param screen The part of the dialog that has the focus while the viewer uses the menu.
 * @param onKey Called for every key, also while the viewer holds one down.
 * @param onClose Called when the viewer wants to close the menu.
 * @returns A function that stops listening.
 */
export function listenToMenuKeys(dlg: HTMLElement, screen: HTMLElement, onKey: (key: MenuKey, isRepeated: boolean) => void, onClose: () => void) {
    const closeButton = dlg.querySelector<HTMLElement>('.menuKeys-close')!;

    dlg.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) {
            return;
        }

        const key = KEYBOARD_KEYS[e.key];
        if (key === 'Enter' && e.target === closeButton) {
            return;
        }

        if (key) {
            onKey(key, e.repeat);
        } else if (e.key === 'Escape') {
            onClose();
        } else {
            return;
        }

        // Nobody else gets to know that the viewer is there, and the screen saver would start.
        inputManager.notify();
        e.preventDefault();
        e.stopPropagation();
    });

    const onCommand = (e: CustomEvent<{ command: string }>) => {
        const { command } = e.detail;
        if (COMMAND_KEYS[command]) {
            onKey(COMMAND_KEYS[command], false);
        } else if (command === 'back') {
            onClose();
        } else {
            return;
        }

        e.preventDefault();
        e.stopPropagation();
    };

    for (const key of new Set(Object.values(KEYBOARD_KEYS))) {
        const button = dlg.querySelector<HTMLElement>(`.menuKeys-key${key}`)!;
        button.tabIndex = -1;
        button.addEventListener('click', () => {
            onKey(key, false);
            screen.focus();
        });
    }

    closeButton.addEventListener('click', onClose);
    inputManager.on(dlg, onCommand);
    return () => inputManager.off(dlg, onCommand);
}
