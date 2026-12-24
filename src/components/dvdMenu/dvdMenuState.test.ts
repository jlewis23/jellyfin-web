import { describe, expect, it } from 'vitest';

import { type DvdMenuState, getNextButton } from './dvdMenuState';

const button = (up: number, down: number, left: number, right: number) => ({
    Left: 0,
    Top: 0,
    Width: 10,
    Height: 10,
    PressOnSelect: false,
    ButtonUp: up,
    ButtonDown: down,
    ButtonLeft: left,
    ButtonRight: right
});

const menu: DvdMenuState = {
    SessionId: 'session',
    Number: 1,
    Type: 'Menu',
    Width: 720,
    Height: 480,
    AspectRatio: 16 / 9,
    Buttons: [button(2, 2, 1, 5), button(1, 1, 0, 2)],
    SelectedButton: 1,
    TitleNumber: 0,
    RunTimeTicks: 0,
    StartPositionTicks: 0
};

describe('getNextButton', () => {
    it('should follow the disc\'s links between buttons', () => {
        expect(getNextButton(menu, 1, 'down')).toBe(2);
        expect(getNextButton(menu, 2, 'up')).toBe(1);
        expect(getNextButton(menu, 1, 'left')).toBe(1);
    });

    it('should stay put when a link leads nowhere', () => {
        expect(getNextButton(menu, 1, 'right')).toBe(1);
        expect(getNextButton(menu, 2, 'left')).toBe(2);
    });

    it('should stay put in a menu without buttons', () => {
        expect(getNextButton({ ...menu, Buttons: [] }, 0, 'down')).toBe(0);
    });
});
