import type { Api } from '@jellyfin/sdk';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import type { Method } from 'axios';

import { ServerConnections } from 'lib/jellyfin-apiclient';

/**
 * Gets the connection to an item's server.
 * @param item The item.
 * @returns The connection.
 */
export function getItemApi(item: BaseItemDto): Api {
    const api = ServerConnections.getApi(item.ServerId!);
    if (!api) {
        throw new Error(`No connection to server ${item.ServerId}`);
    }

    return api;
}

/**
 * Sends a request that the SDK has no function for, such as those about disc menus.
 * @param api The connection to the server.
 * @param method The request's method.
 * @param path Its path.
 * @param params Its parameters.
 * @param timeout How long to wait for the answer, in milliseconds.
 * @returns The answer.
 */
export async function sendRequest<T>(api: Api, method: Method, path: string, params?: object, timeout?: number): Promise<T> {
    const { data } = await api.axiosInstance.request<T>({
        method,
        url: api.getUri(path, params),
        headers: { Authorization: api.authorizationHeader },
        timeout
    });
    return data;
}
