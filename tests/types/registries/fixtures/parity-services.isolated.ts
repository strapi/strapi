// Strict-off parity: services of bundled packages as develop declares them.
// Compiled against develop too. Isolated: the imports load the contracts of these packages.
// By file path: develop has no `typesVersions`, so `/strapi-server` does not resolve there.
import { expectTypeOf } from 'expect-type';
import type contentReleases from '@strapi/content-releases/dist/server/src';
import type reviewWorkflows from '@strapi/review-workflows/dist/server/src';

type ReleaseServices = Extract<typeof contentReleases, { services: unknown }>['services'];
type WorkflowServices = Extract<typeof reviewWorkflows, { services: unknown }>['services'];

// Content Releases: `set` takes a `Date`.
declare const scheduling: ReturnType<ReleaseServices['scheduling']>;

expectTypeOf(scheduling.set).parameter(1).toEqualTypeOf<Date>();

// Review Workflows: `_getAssignedWorkflows` returns a promise of `any[]`, not of `any`.
declare const workflows: ReturnType<WorkflowServices['workflows']>;

expectTypeOf(workflows._getAssignedWorkflows).returns.resolves.toEqualTypeOf<any[]>();
