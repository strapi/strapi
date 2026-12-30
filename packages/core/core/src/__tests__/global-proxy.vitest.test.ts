import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import Strapi from '../Strapi';

const TARGET = 'sso.strapi.test';

describe('global proxy', () => {
  const proxy = http.createServer();

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      proxy.listen(0, '127.0.0.1', resolve);
    });

    const { port } = proxy.address() as AddressInfo;
    const settings: Record<string, string> = {
      'server.proxy.global': `http://127.0.0.1:${port}`,
    };
    const services: Record<string, unknown> = {
      config: { get: (key: string) => settings[key] },
      logger: { info: vi.fn() },
    };
    const strapi = Object.create(Strapi.prototype) as Strapi;
    Object.assign(strapi, { get: (name: string) => services[name] });

    strapi.configureGlobalProxy();
  });

  afterAll(async () => {
    proxy.closeAllConnections();
    await new Promise((resolve) => {
      proxy.close(resolve);
    });
  });

  it('sends the server name of the target in the TLS handshake', async () => {
    const handshake = new Promise<{ tunnel?: string; clientHello: string }>((resolve) => {
      proxy.once('connect', (request, socket) => {
        socket.once('data', (data: Buffer) => {
          resolve({ tunnel: request.url, clientHello: data.toString('latin1') });
          socket.destroy();
        });
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      });
    });

    // The proxy closes the connection after the first message of the handshake
    https.get(`https://${TARGET}/oauth/token`).on('error', () => {});

    const { tunnel, clientHello } = await handshake;

    expect(tunnel).toBe(`${TARGET}:443`);
    expect(clientHello.includes(TARGET)).toBe(true);
  });
});
