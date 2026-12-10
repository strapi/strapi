import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';

declare const app: Core.Strapi;

// The app entry loads bundled providers without pulling in optional plugin contracts:
// the unregistered Sentry service has no members with the switch on.
// @ts-expect-error Unregistered services resolve to `unknown`.
app.plugin('sentry').service('sentry').anything();
// Bundled admin contracts are loaded.
// Loose on purpose: the bundled contract resolves to an object, not any; its members are the admin package's.
expectTypeOf(app.service('admin::permission').engine).not.toBeAny();
expectTypeOf(app.service('admin::permission').engine).toExtend<object>();
// Every bundled package that registers contracts is loaded, including EE-merged admin services.
// Loose on purpose: the bundled contract resolves to a function, not any; its signature is the upload package's.
expectTypeOf(app.plugin('upload').service('upload').formatFileInfo).not.toBeAny();
expectTypeOf(app.plugin('upload').service('upload').formatFileInfo).toExtend<
  (...args: never[]) => unknown
>();
// Loose on purpose: the bundled contract resolves to a function, not any; its signature is the email package's.
expectTypeOf(app.plugin('email').service('email').sendTemplatedEmail).not.toBeAny();
expectTypeOf(app.plugin('email').service('email').sendTemplatedEmail).toExtend<
  (...args: never[]) => unknown
>();
// Loose on purpose: the bundled contract resolves to an object, not any; its members are the package's.
expectTypeOf(app.plugin('content-type-builder').service('content-types')).not.toBeAny();
expectTypeOf(app.plugin('content-type-builder').service('content-types')).toExtend<object>();
// EE-feature plugins register their services only with the feature. This program has no type
// generation marker, so it declares no license scope (see `licensed-*.ts`): they may be undefined.
// Loose on purpose: the licensed contract resolves to an optional function, not any.
expectTypeOf(
  app.plugin('review-workflows').service('workflows')?.getAssignedWorkflow
).not.toBeAny();
expectTypeOf(app.plugin('review-workflows').service('workflows')?.getAssignedWorkflow).toExtend<
  ((...args: never[]) => unknown) | undefined
>();
// Loose on purpose: the licensed contract resolves to an optional function, not any.
expectTypeOf(app.plugin('content-releases').service('release')?.findPage).not.toBeAny();
expectTypeOf(app.plugin('content-releases').service('release')?.findPage).toExtend<
  ((...args: never[]) => unknown) | undefined
>();
// @ts-expect-error The service may be undefined.
app.plugin('content-releases').service('release').findPage satisfies unknown;
// Loose on purpose: the bundled contract resolves to a function, not any; its signature is the admin package's.
expectTypeOf(app.service('admin::role').getSuperAdmin).not.toBeAny();
expectTypeOf(app.service('admin::role').getSuperAdmin).toExtend<(...args: never[]) => unknown>();
// Every service of the admin service map has a contract, including the debug dump.
void app
  .service('admin::debug-dump')
  .generate()
  .then((dump) => dump.dumpVersion satisfies 1);
// No role may match: `findOne` resolves to `null`. The role is its row: every column may be `null`.
void app
  .service('admin::role')
  .findOne({ id: 1 })
  .then((role) => {
    // @ts-expect-error The role may be null.
    role.code satisfies string | null;
    expectTypeOf(role?.code).branded.toEqualTypeOf<string | null | undefined>();
  });
// The super admin role may be missing: `getSuperAdmin` resolves to `null`, not `undefined`.
void app
  .service('admin::role')
  .getSuperAdmin()
  .then((role) => {
    // @ts-expect-error The role may be null.
    role.id satisfies unknown;
    // @ts-expect-error The role is never undefined.
    role satisfies { id: unknown } | undefined;
    // Loose on purpose: the fixture checks the members it reads from the admin package's row type.
    expectTypeOf(role).not.toBeAny();
    expectTypeOf(role).toExtend<{ id: unknown } | null>();
  });
void app
  .service('admin::role')
  .findOneWithUsersCount({ id: 1 })
  .then((role) => {
    // @ts-expect-error The role may be null.
    role.usersCount satisfies number;
    expectTypeOf(role?.usersCount).branded.toEqualTypeOf<number | undefined>();
  });
// The super admin role may be missing: `getSuperAdminWithUsersCount` resolves to `null`.
void app
  .service('admin::role')
  .getSuperAdminWithUsersCount()
  .then((role) => {
    // @ts-expect-error The role may be null.
    role.usersCount satisfies number;
    expectTypeOf(role?.usersCount).branded.toEqualTypeOf<number | undefined>();
    // Loose on purpose: the fixture checks the members it reads from the admin package's row type.
    expectTypeOf(role).not.toBeAny();
    expectTypeOf(role).toExtend<{ usersCount: number } | null>();
  });
// EE-only members stay optional on the shared contract.
// @ts-expect-error `ssoCheckRolesIdForDeletion` only exists in EE.
app.service('admin::role').ssoCheckRolesIdForDeletion([]);
// Optional plugins are not loaded by the app entry.
// @ts-expect-error Unregistered services resolve to `unknown`.
app.plugin('graphql').service('utils').anything();

// The hooks of the Strapi instance are registered by `@strapi/types`.
app.hook('strapi::content-types.afterSync').register(({ oldContentTypes }) => {
  // @ts-expect-error The saved schemas are missing before the first saved start.
  Object.keys(oldContentTypes);
});
// @ts-expect-error Unregistered hooks resolve to `unknown`.
app.hook('plugin::unregistered.hook').register(() => {});

declare const enabled: Strapi.Registries.Settings extends { strict: true } ? true : false;
expectTypeOf(enabled).branded.toEqualTypeOf<true>();
// EE-only admin services do not exist in a CE runtime. Without a declared license scope, their
// contract includes `undefined`.
// @ts-expect-error The service may be undefined.
void app.service('admin::persist-tables').persistTablesWithPrefix('prefix');
// @ts-expect-error The service may be undefined.
void app.service('admin::seat-enforcement').getDisabledUserList();
// Loose on purpose: the licensed contract resolves to an optional function, not any.
expectTypeOf(app.service('admin::seat-enforcement')?.getDisabledUserList).not.toBeAny();
expectTypeOf(app.service('admin::seat-enforcement')?.getDisabledUserList).toExtend<
  ((...args: never[]) => unknown) | undefined
>();

// Core store rows registered by the bundled packages read their JSON shape, or `null` without a row.
void app.store.get({ type: 'plugin', name: 'i18n', key: 'default_locale' }).then((code) => {
  expectTypeOf(code).branded.toEqualTypeOf<string | null>();
  // @ts-expect-error The row may be missing.
  code satisfies string;
});
void app
  .store({ type: 'plugin', name: 'upload', key: 'settings' })
  .get()
  .then((settings) => settings?.sizeOptimization satisfies boolean | undefined);
void app
  .store({ type: 'core', name: 'admin' })
  .get({ key: `homepage-layout:${1}` })
  .then((layout) => layout?.widgets satisfies unknown[] | undefined);
void app.store.set({
  type: 'plugin',
  name: 'upload',
  key: 'settings',
  // @ts-expect-error A registered row takes its whole value.
  value: { sizeOptimization: true },
});
// Unregistered rows keep `unknown`.
void app.store.get({ type: 'type', key: 'setup_initHasRun' }).then((value) => {
  // @ts-expect-error The value is unknown.
  // oxlint-disable-next-line no-unused-expressions
  value.anything;
});

// Events registered by the bundled packages: emits are checked and listeners receive the payloads.
app.eventHub.on('user.delete', (payload) => {
  if ('users' in payload) {
    expectTypeOf(payload.users.map((user) => user.id)).branded.toEqualTypeOf<
      Array<string | number>
    >();
  } else {
    expectTypeOf(payload.user.id).branded.toEqualTypeOf<string | number>();
  }
});
app.eventHub.on('entry.publish', ({ uid, entry }) => {
  // Loose on purpose: the event hub types the uid of any schema; the fixture reads it as a string.
  expectTypeOf(uid).not.toBeAny();
  expectTypeOf(uid).toExtend<string>();
  expectTypeOf(entry.documentId).branded.toEqualTypeOf<string>();
});
void app.eventHub.emit('ee.enable');
// @ts-expect-error A registered event takes its registered payload.
void app.eventHub.emit('entry.create', { model: 'article' });
// Unregistered events keep their permissive types.
void app.eventHub.emit('my-app.custom', 1, 2);

// A schema update that creates a content type names a uid that no schema registers yet.
void app
  .plugin('content-type-builder')
  .service('schema')
  .updateSchema({
    components: [],
    contentTypes: [
      {
        action: 'create',
        uid: 'api::tag.tag',
        displayName: 'Tag',
        singularName: 'tag',
        pluralName: 'tags',
        kind: 'collectionType',
        draftAndPublish: false,
        attributes: [],
        options: {},
        pluginOptions: {},
      },
    ],
  });
