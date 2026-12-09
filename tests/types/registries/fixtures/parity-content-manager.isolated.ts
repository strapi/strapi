// Strict-off parity: the Content Manager services as develop declares them.
// Compiled against develop too. Isolated: the import loads the contracts of the Content Manager.
// By file path: develop has no `typesVersions`, so `/strapi-server` does not resolve there.
import { expectTypeOf } from 'expect-type';
import type contentManager from '@strapi/content-manager/dist/server/src';

type Services = ReturnType<typeof contentManager>['services'];
type PermissionChecker = ReturnType<ReturnType<Services['permission-checker']>['create']>;

declare const permissionChecker: PermissionChecker;

expectTypeOf(permissionChecker).not.toBeAny();
// `sanitizeOutput` returns a promise, not a bare `any`.
expectTypeOf(permissionChecker.sanitizeOutput).returns.not.toBeAny();
expectTypeOf(permissionChecker.sanitizeOutput).returns.toEqualTypeOf<Promise<any>>();
