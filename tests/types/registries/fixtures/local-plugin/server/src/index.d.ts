// The server declaration `@strapi/sdk-plugin` emits for a local plugin (`src/plugins/reviews`),
// at `dist/server/src/index.d.ts`. The consumer test copies `manifest.json` and this folder into
// the plugin's directory. The re-export is what makes the contracts reach the application through
// `types/generated/plugins.d.ts`.
import type { Core } from '@strapi/strapi';

export type * from './types';

declare const _default: {
  policies: Record<string, Core.Policy>;
  middlewares: Record<string, Core.MiddlewareFactory>;
};
export default _default;
