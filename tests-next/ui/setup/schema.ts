import { scaffoldComponent, scaffoldContentType, type App } from '@strapi/tests-shared';

import { COMPONENTS } from './schema/components';
import { CONDITIONAL_FIELDS_COMPONENTS } from './schema/conditional-fields';
import { CONTENT_TYPES } from './schema/content-types';

export { COMPONENTS, CONTENT_TYPES };

/**
 * The content types and components of the ui app, written before any server boots, so the
 * database snapshot, the default roles (Editor, Author) and their permissions already include
 * them.
 *
 * They are those of the legacy test app (`tests/app-template`) that the CE domains use (search,
 * admin, i18n, content-manager, media-library), with the same names, attributes and options, so
 * a migrated spec finds what it had. The base seed (`fixtures/base-seed.ts`) fills them with the
 * entries of the legacy `with-admin` data. Add a content type here only when a migrated spec
 * needs one the legacy app didn't have.
 *
 * Scaffolding is idempotent and runs on every global setup, so a reused app picks up a new
 * content type. Removing one leaves its files in a reused app: run once with
 * TESTS_REGENERATE=true.
 */
export const scaffoldUiSchema = (app: App) => {
  for (const component of [...COMPONENTS, ...CONDITIONAL_FIELDS_COMPONENTS]) {
    scaffoldComponent(app, component);
  }
  for (const contentType of CONTENT_TYPES) {
    scaffoldContentType(app, contentType);
  }
};
