import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hasDiscMenu } from './discMenu';
import { reloadDiscMenuButton } from './discMenuButton';

vi.mock('./discMenu', () => ({ hasDiscMenu: vi.fn() }));

describe('reloadDiscMenuButton', () => {
    const disc = { Id: 'disc' } as BaseItemDto;
    const other = { Id: 'other' } as BaseItemDto;
    let page: HTMLElement;

    const isShown = () => !page.querySelector('.btnDiscMenu')!.classList.contains('hide');

    /** Starts a check whose answer comes later. */
    const check = (item: BaseItemDto) => {
        let answer: (hasMenu: boolean) => void;
        vi.mocked(hasDiscMenu).mockReturnValueOnce(new Promise(resolve => {
            answer = resolve;
        }));
        const done = reloadDiscMenuButton(page, item, true);
        return (hasMenu: boolean) => {
            answer(hasMenu);
            return done;
        };
    };

    beforeEach(() => {
        vi.mocked(hasDiscMenu).mockReset();
        page = document.createElement('div');
        page.innerHTML = '<button class="btnDiscMenu hide"></button>';
    });

    it('should show the button once it is sure that there is a menu', async () => {
        const answer = check(disc);
        expect(isShown()).toBe(false);
        await answer(true);
        expect(isShown()).toBe(true);
    });

    it('should hide the button while it checks again', async () => {
        await check(disc)(true);
        const answer = check(disc);
        expect(isShown()).toBe(false);
        await answer(false);
        expect(isShown()).toBe(false);
    });

    it('should not ask if the viewer can\'t play the item', async () => {
        await reloadDiscMenuButton(page, disc, false);
        expect(hasDiscMenu).not.toHaveBeenCalled();
        expect(isShown()).toBe(false);
    });

    it.each([
        [ 'another item', other ],
        [ 'the same item on another device', disc ]
    ])('should ignore a late answer when the page is already about %s', async (_reason, item) => {
        const answerFirst = check(disc);
        const answerSecond = check(item);
        await answerSecond(false);
        await answerFirst(true);
        expect(isShown()).toBe(false);
    });

    it('should ignore a late answer that there is no menu', async () => {
        const answerFirst = check(other);
        const answerSecond = check(disc);
        await answerSecond(true);
        await answerFirst(false);
        expect(isShown()).toBe(true);
    });
});
