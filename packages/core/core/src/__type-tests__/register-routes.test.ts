/**
 * Type-level regression tests for `toPluginRouter`, compiled by `yarn test:ts`
 * (tsc -p tsconfig.json) and excluded from the build. Each block must compile.
 */
import type { Core } from '@strapi/types';

import { toPluginRouter } from '../services/server/register-routes';

declare const routeInputs: Core.RouteInput[];
declare const router: Core.Router;

// A plugin routes entry that is an array of route inputs (no `info` yet) wraps into a router
// without a cast: the wrapped routes carry `info`.
toPluginRouter(routeInputs, 'my-plugin') satisfies Core.Router;

// A router object passes through.
toPluginRouter(router, 'my-plugin') satisfies Core.Router;
