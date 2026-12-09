// @parity-settings: strict
// Strict-off parity: the admin form extensions, with the `strict` compiler option only: the error
// depends on it (null checks). Compiled against develop too. Isolated: the import loads the
// contracts of the admin.
// By file path: develop has no `typesVersions`, so `/strapi-server` does not resolve there.
import type admin from '@strapi/admin/dist/server/src';

type FormExtensions = ReturnType<(typeof admin)['services']['form-extensions']>;

declare const { save }: Awaited<ReturnType<FormExtensions['internal_prepare']>>;

export const saveNull = save<{ id: number } | null>;
// @ts-expect-error `undefined` is not an entity.
export const saveUndefined = save<{ id: number } | undefined>;
