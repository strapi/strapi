import path from 'node:path';
import { StrapiMonorepo } from './monorepo';

/**
 * The path mappings/aliases used by various tools in the monorepo to map imported modules to
 * source files in order to speed up rebuilding and avoid having a separate watcher process to build
 * from `src` to `lib`.
 *
 * This file is currently read by:
 * - Webpack when running the dev server (only when running in this monorepo)
 */
const devAliases: Record<string, string> = {
  '@strapi/admin/strapi-admin': './packages/core/admin/admin/src',
  '@strapi/content-releases/strapi-admin': './packages/core/content-releases/admin/src',
  '@strapi/content-manager/strapi-admin': './packages/core/content-manager/admin/src',
  '@strapi/content-type-builder/strapi-admin': './packages/core/content-type-builder/admin/src',
  '@strapi/email/strapi-admin': './packages/core/email/admin/src',
  '@strapi/upload/strapi-admin': './packages/core/upload/admin/src',
  '@strapi/plugin-cloud/strapi-admin': './packages/plugins/cloud/admin/src',
  '@strapi/plugin-color-picker/strapi-admin': './packages/plugins/color-picker/admin/src',
  '@strapi/plugin-documentation/strapi-admin': './packages/plugins/documentation/admin/src',
  '@strapi/plugin-graphql/strapi-admin': './packages/plugins/graphql/admin/src',
  '@strapi/i18n/strapi-admin': './packages/plugins/i18n/admin/src',
  '@strapi/plugin-sentry/strapi-admin': './packages/plugins/sentry/admin/src',
  '@strapi/plugin-users-permissions/strapi-admin': './packages/plugins/users-permissions/admin/src',
  '@strapi/review-workflows/strapi-admin': './packages/core/review-workflows/admin/src',
};

/**
 * The Enterprise sources of `@strapi/admin`. They sit beside the `admin/src` the alias names, and
 * the production build compiles both into one `dist/admin`
 */
const eeAdminSource = './packages/core/admin/ee/admin/src';

const getMonorepoEeAdminSource = ({
  monorepo,
}: {
  monorepo?: StrapiMonorepo;
}): string | undefined => (monorepo?.path ? path.join(monorepo.path, eeAdminSource) : undefined);

const getMonorepoAliases = ({ monorepo }: { monorepo?: StrapiMonorepo }) => {
  if (!monorepo?.path) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(devAliases).map(([key, modulePath]) => {
      return [key, path.join(monorepo.path, modulePath)];
    })
  );
};

/**
 * Adds the monorepo aliases to the base aliases. A base key for the same module, or for a subpath
 * of it, is removed: it points at `dist`, and would load a second copy beside the sources.
 */
const mergeMonorepoAliases = <T>(
  aliases: Record<string, T>,
  monorepoAliases: Record<string, string>
): Record<string, T | string> => {
  const monorepoKeys = Object.keys(monorepoAliases);
  const isReplaced = (key: string) => {
    const request = key.replace(/\$$/, '');
    return monorepoKeys.some((mod) => request === mod || request.startsWith(`${mod}/`));
  };

  return {
    ...Object.fromEntries(Object.entries(aliases).filter(([key]) => !isReplaced(key))),
    ...monorepoAliases,
  };
};

export { getMonorepoAliases, getMonorepoEeAdminSource, mergeMonorepoAliases };
