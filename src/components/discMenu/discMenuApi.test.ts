import { Api } from '@jellyfin/sdk';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import axios, { type InternalAxiosRequestConfig } from 'axios';
import { describe, expect, it, vi } from 'vitest';

import { getItemApi, sendRequest } from './discMenuApi';

const { getApi } = vi.hoisted(() => ({ getApi: vi.fn() }));

vi.mock('lib/jellyfin-apiclient', () => ({ ServerConnections: { getApi } }));

describe('sendRequest', () => {
    it('should send a request to the item\'s server, in the viewer\'s name', async () => {
        const adapter = vi.fn((config: InternalAxiosRequestConfig) => Promise.resolve({
            data: '{"SessionId":"session"}', status: 200, statusText: 'OK', headers: {}, config
        }));
        const client = { name: 'app', version: '1' };
        const device = { name: 'browser', id: 'device' };
        getApi.mockReturnValue(new Api('https://server/jellyfin', client, device, 'token', axios.create({ adapter })));

        const api = getItemApi({ ServerId: 'server' } as BaseItemDto);
        const answer = await sendRequest(api, 'POST', 'Videos/item/DvdMenu', { skipToMenu: true, language: undefined }, 10_000);

        expect(getApi).toHaveBeenCalledWith('server');
        expect(answer).toEqual({ SessionId: 'session' });
        const [ config ] = adapter.mock.calls[0];
        expect(config).toMatchObject({ method: 'post', url: 'https://server/jellyfin/Videos/item/DvdMenu?skipToMenu=true', timeout: 10_000 });
        expect(config.headers.get('Authorization')).toContain('Token="token"');
    });
});

describe('getItemApi', () => {
    it('should fail if there is no connection to the server', () => {
        getApi.mockReturnValue(undefined);

        expect(() => getItemApi({ ServerId: 'server' } as BaseItemDto)).toThrow('No connection to server server');
    });
});
