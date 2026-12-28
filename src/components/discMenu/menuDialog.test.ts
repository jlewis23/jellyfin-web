import { beforeEach, describe, expect, it, vi } from 'vitest';

import dialogHelper from 'components/dialogHelper/dialogHelper';

import { MenuDialog } from './menuDialog';

vi.mock('components/dialogHelper/dialogHelper', () => ({
    default: { createDialog: vi.fn(), open: vi.fn(), close: vi.fn() }
}));
vi.mock('lib/globalize', () => ({ default: { translate: (key: string) => key } }));

describe('MenuDialog', () => {
    beforeEach(() => {
        vi.mocked(dialogHelper.createDialog).mockReset().mockImplementation(() => document.createElement('div'));
        // As the real one, this tells at once that the dialog closes.
        vi.mocked(dialogHelper.close).mockReset().mockImplementation((dlg: HTMLElement) => {
            dlg.dispatchEvent(new CustomEvent('closing'));
        });
    });

    it('should show the menu in a dialog with a name', () => {
        const { element } = new MenuDialog('test', '<p>menu</p>');
        expect(element.outerHTML).toBe('<div class="test" role="dialog" aria-label="DiscMenu" tabindex="-1"><p>menu</p></div>');
    });

    it('should keep the focus after a click beside the menu, and give it back', () => {
        const dialog = new MenuDialog('test', '<button>button</button>');
        document.body.append(dialog.element);
        dialog.element.focus();
        expect(document.activeElement).toBe(dialog.element);

        const button = dialog.element.querySelector('button')!;
        button.focus();
        dialog.onFocusLost = () => button.focus();
        dialog.element.focus();
        expect(document.activeElement).toBe(button);
    });

    it('should resolve once the dialog has closed', async () => {
        vi.mocked(dialogHelper.open).mockResolvedValue('closed');
        const dialog = new MenuDialog('test', '');
        expect(await dialog.open()).toBe('closed');
        expect(dialogHelper.open).toHaveBeenCalledWith(dialog.element);
    });

    it('should close only once', () => {
        const dialog = new MenuDialog('test', '');
        expect(dialog.isClosing).toBe(false);
        dialog.close();
        expect(dialog.isClosing).toBe(true);
        dialog.close();
        expect(dialogHelper.close).toHaveBeenCalledExactlyOnceWith(dialog.element);
    });

    it('should notice that the browser\'s back button closes it', () => {
        const dialog = new MenuDialog('test', '');
        dialog.element.dispatchEvent(new CustomEvent('closing'));
        expect(dialog.isClosing).toBe(true);
        dialog.close();
        expect(dialogHelper.close).not.toHaveBeenCalled();
    });

    it('should cover the screen until it has closed', () => {
        // Clicks beside a dialog close it, also a second time.
        expect(new MenuDialog('test', '')).toBeDefined();
        expect(dialogHelper.createDialog).toHaveBeenCalledWith(expect.objectContaining({ size: 'fullscreen', exitAnimation: 'fadeout' }));
    });
});
