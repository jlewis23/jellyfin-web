/* eslint-disable compat/compat -- isBlurayMenuSupported checks for these */
import { describe, expect, it, vi } from 'vitest';

import { type BlurayMenuMessage, readMessages } from './blurayMenuMessages';

const createMessage = (type: string, content: number[]) => [
    type.charCodeAt(0),
    content.length & 0xff,
    content.length >> 8,
    0,
    0,
    ...content
];

const encode = (text: string) => [ ...new TextEncoder().encode(text) ];

async function read(data: number[], chunkSize: number) {
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (let i = 0; i < data.length; i += chunkSize) {
                controller.enqueue(new Uint8Array(data.slice(i, i + chunkSize)));
            }
            controller.close();
        }
    });

    const messages: BlurayMenuMessage[] = [];
    for await (const message of readMessages(stream)) {
        messages.push(message);
    }
    return messages;
}

describe('readMessages', () => {
    it('should stop when the connection is given up, also if the browser goes on receiving', async () => {
        const cancel = vi.fn();
        const connection = new AbortController();
        const reading = (async () => {
            for await (const message of readMessages(new ReadableStream({ cancel }), undefined, connection.signal)) {
                console.log(message);
            }
        })();
        connection.abort();
        await reading;
        expect(cancel).toHaveBeenCalled();
    });

    const video = { MediaSourceId: 'abc', RunTimeTicks: 20, StartPositionTicks: 10, IsTitle: true };
    const data = [
        ...createMessage('S', [ 0x80, 0x07, 0x38, 0x04 ]),
        ...createMessage('K', []),
        ...createMessage('O', [ 0x2c, 0x01, 0x05, 0x00, 1, 2, 3 ]),
        ...createMessage('V', encode(JSON.stringify(video))),
        ...createMessage('E', encode('Für Elise'))
    ];

    it.each([ 1, 7, 1000 ])('should read messages that arrive in pieces of %i bytes', async chunkSize => {
        const messages = await read(data, chunkSize);

        expect(messages.map(m => m.type)).toEqual([ 'size', 'picture', 'video', 'error' ]);
        expect(messages[0]).toEqual({ type: 'size', width: 1920, height: 1080 });
        expect(messages[1]).toMatchObject({ left: 300, top: 5 });
        expect((messages[1] as { picture: Blob }).picture.size).toBe(3);
        expect(messages[2]).toEqual({ type: 'video', video });
        expect(messages[3]).toEqual({ type: 'error', reason: 'Für Elise' });
    });

    it('should leave out a message that got cut off', async () => {
        const messages = await read(data.slice(0, -1), 1000);

        expect(messages.map(m => m.type)).toEqual([ 'size', 'picture', 'video' ]);
    });
});

/* eslint-enable compat/compat */
