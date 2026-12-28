/** A button of a DVD menu. Buttons are numbered from 1. */
export interface DvdMenuButton {
    Left: number;
    Top: number;
    Width: number;
    Height: number;
    PressOnSelect: boolean;
    ButtonUp: number;
    ButtonDown: number;
    ButtonLeft: number;
    ButtonRight: number;
}

/** Where the server's DVD player is on the disc. */
export interface DvdMenuState {
    SessionId: string;
    /** Goes up with each request that has the disc go on. The server counts only one for each number. */
    Number: number;
    Type: 'Stopped' | 'Menu' | 'Title';
    /** The menu screen. Its pictures only change when this does. */
    ScreenId?: string | null;
    Width: number;
    Height: number;
    AspectRatio: number;
    Buttons: DvdMenuButton[];
    SelectedButton: number;
    /** The media source to play for a title. */
    MediaSourceId?: string | null;
    TitleNumber: number;
    RunTimeTicks: number;
    StartPositionTicks: number;
    /** The tracks chosen in the disc's menus, if any were. A subtitle track of -1 means none. */
    AudioStreamIndex?: number | null;
    SubtitleStreamIndex?: number | null;
}

export type DvdMenuDirection = 'up' | 'down' | 'left' | 'right';

/**
 * Finds the button a direction leads to. The disc says how its buttons connect.
 * @param state The menu.
 * @param selected The number of the selected button.
 * @param direction The direction.
 * @returns The number of the button to select, which is the same one if the direction leads nowhere.
 */
export function getNextButton(state: DvdMenuState, selected: number, direction: DvdMenuDirection): number {
    const button = state.Buttons[selected - 1];
    if (!button) {
        return selected;
    }

    const next = {
        up: button.ButtonUp,
        down: button.ButtonDown,
        left: button.ButtonLeft,
        right: button.ButtonRight
    }[direction];

    return next >= 1 && next <= state.Buttons.length ? next : selected;
}
