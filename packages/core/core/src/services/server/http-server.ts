import http from 'node:http';
import type { Socket } from 'node:net';
import type { Core } from '@strapi/types';

export interface Server extends http.Server {
  destroy: () => Promise<void>;
}

/**
 * Thin standalone Node `http.Server` wrapper over Strapi's public `toNodeHandler()` listener.
 * Uses the exact same request/upgrade boundary available to external host servers.
 */
const createHTTPServer = (strapi: Core.Strapi, listener: http.RequestListener): Server => {
  const connections = new Set<Socket>();

  const options = strapi.config.get<http.ServerOptions>('server.http.serverOptions', {});

  const server: http.Server = http.createServer(options, listener);

  server.on('connection', (connection) => {
    connections.add(connection);

    connection.on('close', () => {
      connections.delete(connection);
    });
  });

  // handle port in use cleanly
  server.on('error', (err) => {
    if ('code' in err && 'port' in err && err.code === 'EADDRINUSE') {
      return strapi.stopWithError(`The port ${err.port} is already used by another application.`);
    }

    strapi.log.error(err);
  });

  const destroy = async () => {
    for (const connection of connections) {
      connection.destroy();

      connections.delete(connection);
    }

    if (!server.listening) {
      return;
    }

    return new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  };

  return Object.assign(server, { destroy });
};

export { createHTTPServer };
