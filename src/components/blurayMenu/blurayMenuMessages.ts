/* eslint-disable compat/compat -- isBlurayMenuSupported checks for these */
/** The video that a Blu-ray menu wants to show. */
export interface BlurayMenuVideo {
    /** Goes up with each video that the menu shows. */
    Number: number;
    MediaSourceId: string;
    RunTimeTicks: number;
    StartPositionTicks: number;
    /** Where to go on after the end, if the video loops. */
    LoopPositionTicks?: number | null;
    /** The tracks that the disc chose, by its settings or by those in its menus. A subtitle track of -1 means none. */
    AudioStreamIndex?: number | null;
    SubtitleStreamIndex?: number | null;
    /** Whether this is a title to play by itself, such as the movie, and not part of the menu. */
    IsTitle: boolean;
}

export type BlurayMenuMessage =
    /** The size of the menu's graphics, which start out transparent. */
    { type: 'size', width: number, height: number }
    /** The new picture of an area of the graphics. */
    | { type: 'picture', left: number, top: number, picture: Blob }
    | { type: 'video', video: BlurayMenuVideo }
    /** The menu, or the video that it wants to show, has failed. */
    | { type: 'error', reason: string };

/** A letter for the type, and the content's length. */
const HEADER_SIZE = 5;

function parseMessage(type: string, content: Uint8Array<ArrayBuffer>): BlurayMenuMessage | null {
    const view = new DataView(content.buffer, content.byteOffset, content.byteLength);
    switch (type) {
        case 'S':
            return { type: 'size', width: view.getUint16(0, true), height: view.getUint16(2, true) };
        case 'O':
            return {
                type: 'picture',
                left: view.getUint16(0, true),
                top: view.getUint16(2, true),
                picture: new Blob([ content.subarray(4) ], { type: 'image/png' })
            };
        case 'V':
            return { type: 'video', video: JSON.parse(new TextDecoder().decode(content)) };
        case 'E':
            return { type: 'error', reason: new TextDecoder().decode(content) };
        default:
            // Others only keep the connection open.
            return null;
    }
}

/**
 * Reads what the server sends about a Blu-ray menu.
 * @param stream The response's body.
 * @param onData Called whenever something arrives, which can also be a sign that the connection is still open.
 * @param signal Ends the reading. Old browsers only know requests that can't be aborted anymore once the answer arrives.
 * @yields The messages.
 */
export async function* readMessages(stream: ReadableStream<Uint8Array>, onData?: () => void, signal?: AbortSignal): AsyncGenerator<BlurayMenuMessage> {
    const reader = stream.getReader();
    signal?.addEventListener('abort', () => {
        reader.cancel().catch(() => {
            // It has ended already.
        });
    });
    let data = new Uint8Array(0);
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                return;
            }

            onData?.();

            const joined = new Uint8Array(data.length + value.length);
            joined.set(data);
            joined.set(value, data.length);
            data = joined;

            while (data.length >= HEADER_SIZE) {
                const end = HEADER_SIZE + new DataView(data.buffer, data.byteOffset).getUint32(1, true);
                if (data.length < end) {
                    break;
                }

                const message = parseMessage(String.fromCharCode(data[0]), data.slice(HEADER_SIZE, end));
                data = data.subarray(end);
                if (message) {
                    yield message;
                }
            }
        }
    } finally {
        reader.releaseLock();
    }
}

/* eslint-enable compat/compat */
