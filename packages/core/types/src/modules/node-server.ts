import type * as http from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * Node-only HTTP server and Upgrade adapter types (RFC 2).
 *
 * Isolated from `modules/http.ts` so runtime-agnostic Web Fetch contracts stay free of
 * `node:http` and `node:stream` imports.
 */

export interface HTTPServer extends http.Server {
  destroy: () => Promise<void>;
}

export interface NodeHandlerOptions {
  basePath?: string;
  stripBasePath?: boolean;
}

export interface AttachUpgradeOptions {
  basePath?: string;
  /**
   * Policy when an HTTP Upgrade request does not match any registered Strapi upgrade path:
   * - `'reject'`: write `HTTP/1.1 404 Not Found` and end the socket (standalone default)
   * - `'ignore'`: leave the socket untouched for host-owned upgrade listeners (embedded / Vite HMR)
   */
  onUnmatched?: 'reject' | 'ignore';
}

export interface UpgradeContext {
  params: Record<string, string>;
  path: string;
  /** The actual host `http.Server` receiving the upgrade (never forces lazy `strapi.server.httpServer`). */
  server: http.Server;
}

export type UpgradeHandler = (
  req: http.IncomingMessage,
  socket: Duplex,
  head: Buffer,
  ctx: UpgradeContext
) => void | Promise<void>;

export interface NodeServerAdapter {
  httpServer: http.Server;
  toNodeHandler(options?: NodeHandlerOptions): http.RequestListener;
  upgrade(path: string, handler: UpgradeHandler): this;
  attachUpgradeHandlers(nodeServer: http.Server, options?: AttachUpgradeOptions): () => void;
  listen(...args: any[]): http.Server;
  destroy(): Promise<void>;
}
