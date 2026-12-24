import { beforeEach, describe, expect, it, vi } from 'vitest';

import inputManager from 'scripts/inputManager';

import { getMenuButtonsHtml, listenToMenuKeys } from './menuKeys';

vi.mock('elements/emby-button/paper-icon-button-light', () => ({}));
vi.mock('lib/globalize', () => ({ default: { translate: (key: string) => key } }));
vi.mock('scripts/inputManager', () => ({
    default: {
        on: (element: HTMLElement, callback: EventListener) => element.addEventListener('command', callback),
        off: (element: HTMLElement, callback: EventListener) => element.removeEventListener('command', callback),
        notify: vi.fn()
    }
}));

describe('listenToMenuKeys', () => {
    const onKey = vi.fn();
    const onClose = vi.fn();
    let dlg: HTMLElement;
    let screen: HTMLElement;
    let stopListening: () => void;

    const getButton = (label: string) => dlg.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!;

    /** Sends an event and tells whether the menu kept it for itself. */
    const send = (event: Event, target = screen) => {
        const onLeft = vi.fn();
        document.body.addEventListener(event.type, onLeft, { once: true });
        target.dispatchEvent(event);
        document.body.removeEventListener(event.type, onLeft);
        return event.defaultPrevented && !onLeft.mock.calls.length;
    };

    const press = (key: string, options?: KeyboardEventInit, target?: HTMLElement) =>
        send(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }), target);

    const getKeys = () => onKey.mock.calls.map(([ key ]) => key);

    const command = (name: string) =>
        send(new CustomEvent('command', { detail: { command: name }, bubbles: true, cancelable: true }));

    beforeEach(() => {
        onKey.mockReset();
        onClose.mockReset();
        dlg = document.createElement('div');
        dlg.innerHTML = `<div class="screen" tabindex="-1"></div>${getMenuButtonsHtml()}`;
        document.body.innerHTML = '';
        document.body.append(dlg);
        screen = dlg.querySelector<HTMLElement>('.screen')!;
        stopListening = listenToMenuKeys(dlg, screen, onKey, onClose);
    });

    it('should know the keys of keyboards', () => {
        for (const key of [ 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter' ]) {
            expect(press(key)).toBe(true);
        }
        expect(getKeys()).toEqual([ 'Up', 'Down', 'Left', 'Right', 'Enter' ]);

        expect(press('Escape')).toBe(true);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('should know the keys of remote controls and gamepads', () => {
        for (const name of [ 'up', 'down', 'left', 'right', 'select' ]) {
            expect(command(name)).toBe(true);
        }
        expect(press('GamepadA')).toBe(true);
        expect(getKeys()).toEqual([ 'Up', 'Down', 'Left', 'Right', 'Enter', 'Enter' ]);

        expect(command('back')).toBe(true);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('should tell a key that is held down from others', () => {
        press('ArrowDown');
        press('ArrowDown', { repeat: true });
        expect(onKey.mock.calls).toEqual([ [ 'Down', false ], [ 'Down', true ] ]);
    });

    it('should let the app know that the viewer is there', () => {
        vi.mocked(inputManager.notify).mockReset();
        press('a');
        expect(inputManager.notify).not.toHaveBeenCalled();
        press('ArrowDown');
        expect(inputManager.notify).toHaveBeenCalledTimes(1);
    });

    it('should leave other keys alone', () => {
        expect(press('a')).toBe(false);
        expect(press('ArrowLeft', { altKey: true })).toBe(false);
        expect(command('volumeup')).toBe(false);
        // This presses the button.
        expect(press('Enter', undefined, getButton('ButtonClose'))).toBe(false);

        expect(onKey).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('should have buttons that leave the focus to the menu', () => {
        for (const label of [ 'Up', 'Down', 'ButtonArrowLeft', 'ButtonArrowRight', 'ButtonOk' ]) {
            const button = getButton(label);
            button.focus();
            button.click();
            expect(document.activeElement).toBe(screen);
            expect(button.tabIndex).toBe(-1);
        }
        expect(getKeys()).toEqual([ 'Up', 'Down', 'Left', 'Right', 'Enter' ]);

        getButton('ButtonClose').click();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('should stop listening to remote controls and gamepads', () => {
        stopListening();
        expect(command('up')).toBe(false);
        expect(onKey).not.toHaveBeenCalled();
    });
});
