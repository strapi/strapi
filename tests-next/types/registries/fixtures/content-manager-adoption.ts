// @program settings.d.ts
import { expectTypeOf } from 'expect-type';
import type { Core, Modules, Schema, Struct } from '@strapi/strapi';
import type { Controllers, Services } from '@strapi/content-manager/strapi-server';
import type {} from '@strapi/admin/strapi-server';

declare const app: Core.Strapi;

const documents = app.plugin('content-manager').service('document-manager');
const document = documents.findOne('document', 'api::article.article');
expectTypeOf(document).branded.toEqualTypeOf<Promise<Modules.Documents.AnyDocument | null>>();
// @ts-expect-error Document lookups can miss.
document satisfies Promise<Modules.Documents.AnyDocument>;
// @ts-expect-error Full UID lookups preserve argument contracts.
app.service('plugin::content-manager.document-manager').findOne(1, 'api::article.article');
// @ts-expect-error Registered document services have no arbitrary methods.
documents.missing();
const locales = documents.findLocales('document', 'api::article.article', {
  populate: { author: true },
});
expectTypeOf(locales.then((rows) => rows.map((row) => row.documentId))).branded.toEqualTypeOf<
  Promise<string[]>
>();
// @ts-expect-error Locale rows are documents, not `any`.
locales satisfies Promise<{ documentId: number }[]>;
expectTypeOf(
  documents
    .findPage({ page: '1', pageSize: '10' }, 'api::article.article')
    .then((result) => result.pagination.page)
).branded.toEqualTypeOf<Promise<number>>();
documents.countDraftRelations('document', 'api::article.article');
// @ts-expect-error A given locale is a string.
documents.countDraftRelations('document', 'api::article.article', 1);

const metadata = app.plugin('content-manager').service('document-metadata');
expectTypeOf(
  metadata.getStatus({ documentId: 'document', publishedAt: null })
).branded.toEqualTypeOf<'draft' | 'published' | 'modified'>();
// @ts-expect-error Version metadata requires a document, not null.
metadata.getMetadata('api::article.article', null);
const availableLocales = metadata
  .getMetadata('api::article.article', { documentId: 'document', locale: 'en' })
  .then((result) => result.availableLocales);
expectTypeOf(availableLocales).branded.toEqualTypeOf<Promise<Services.AvailableLocale[]>>();
expectTypeOf(
  availableLocales.then((locales) => locales.map((locale) => locale.locale))
).branded.toEqualTypeOf<Promise<(string | null)[]>>();
// @ts-expect-error Available locales are typed, not `any`.
availableLocales satisfies Promise<{ locale: number }[]>;

const structure = app.service('plugin::content-manager.content-structure').getContentStructure();
expectTypeOf(structure).branded.toEqualTypeOf<
  Promise<Modules.ContentStructure.ResolvedContentStructure | null>
>();
// @ts-expect-error The navigation file can be absent.
structure satisfies Promise<Modules.ContentStructure.ResolvedContentStructure>;

const uid = app.plugin('content-manager').service('uid');
expectTypeOf(
  uid.generateUIDField({
    contentTypeUID: 'api::article.article',
    field: 'slug',
    data: {},
  })
).branded.toEqualTypeOf<Promise<string>>();
// @ts-expect-error The UID value must be a string.
uid.checkUIDAvailability({ contentTypeUID: 'api::article.article', field: 'slug', value: 3 });

const fields = app.plugin('content-manager').service('field-sizes');
// Loose on purpose: the default size is one of the package's sizes; the fixture reads it as a number.
expectTypeOf(fields.getFieldSize('string').default).not.toBeAny();
expectTypeOf(fields.getFieldSize('string').default).toExtend<number>();
// @ts-expect-error A field size is an object with a default size.
fields.setFieldSize('string', 12);
expectTypeOf(fields.hasFieldSize(undefined)).branded.toEqualTypeOf<boolean>();
const metrics = app.plugin('content-manager').service('metrics');
// @ts-expect-error A configuration event requires its content type and configuration.
metrics.sendDidConfigureListView();

const preview = app.plugin('content-manager').service('preview');
expectTypeOf(
  preview.getPreviewUrl('api::article.article', {
    documentId: 'document',
    status: 'published',
  })
).branded.toEqualTypeOf<Promise<string | null | undefined>>();
// @ts-expect-error The document version needs its publication status.
preview.getPreviewUrl('api::article.article', { documentId: 'document', locale: 'en' });
declare const contentType: Struct.ContentTypeSchema;
app.service('plugin::content-manager.permission').canConfigureContentType({
  // @ts-expect-error Configuration checks take a user ability, not any value.
  userAbility: {},
  contentType,
});

declare const userAbility: Parameters<
  Services.PermissionCheckerService['create']
>[0]['userAbility'];
const checker = app
  .service('plugin::content-manager.permission-checker')
  .create({ userAbility, model: 'api::article.article' });
declare const article: Modules.Documents.AnyDocument | null;
expectTypeOf(checker.sanitizeOutput(article)).branded.toEqualTypeOf<
  Promise<Modules.Documents.AnyDocument | null>
>();
// @ts-expect-error Sanitized output keeps the type of its input, not `any`.
checker.sanitizeOutput(article) satisfies Promise<{ documentId: number }>;
expectTypeOf(
  checker
    .sanitizeUpdateInput(article)({ title: 'Article' })
    .then((data) => data.title)
).branded.toEqualTypeOf<Promise<string>>();
// @ts-expect-error Sanitized input keeps the type of its input, not `any`.
checker.sanitizeCreateInput({ title: 'Article' }) satisfies Promise<{ title: number }>;

const contentTypes = app.plugin('content-manager').service('content-types');
expectTypeOf(
  contentTypes
    .findConfiguration({ uid: 'api::article.article' })
    .then((configuration) => configuration.settings.mainField)
).branded.toEqualTypeOf<Promise<string>>();
expectTypeOf(
  contentTypes.updateConfiguration({ uid: 'api::article.article' }, { options: {} })
).branded.toEqualTypeOf<Promise<Services.ContentTypeConfiguration>>();
contentTypes.findContentTypesByKind('collectionType');
// @ts-expect-error The kind is passed as is, not wrapped in an object.
contentTypes.findContentTypesByKind({ kind: 'collectionType' });
expectTypeOf(
  app
    .service('plugin::content-manager.components')
    .findAllComponents()
    .flatMap((component) => Object.values(component.attributes))
    .map((attribute) => attribute.type)
).branded.toEqualTypeOf<Schema.Attribute.Kind[]>();
const seo = app.plugin('content-manager').service('components').findConfiguration({
  uid: 'shared.seo',
  category: 'shared',
});
expectTypeOf(seo).branded.toEqualTypeOf<Promise<Services.ComponentModelConfiguration>>();
// @ts-expect-error Component configurations are not content type configurations.
seo satisfies Promise<Services.ContentTypeConfiguration>;

const builder = app.service('plugin::content-manager.populate-builder')('api::article.article');
expectTypeOf(
  builder.populateFromQuery({}).populateDeep().countRelations({ toOne: false }).build()
).branded.toEqualTypeOf<Promise<Services.Populate | undefined>>();
// @ts-expect-error A fresh builder has no population yet.
builder.build() satisfies Promise<Services.Populate>;
// @ts-expect-error Populate depth is numeric.
builder.populateDeep('all');
// @ts-expect-error Registered builders have no arbitrary chain methods.
builder.missing();

// History services and controllers only exist with the `cms-content-history` feature. This program
// declares no license scope (see `licensed-*.ts`): they may be undefined.
const versions = app
  .service('plugin::content-manager.history')
  ?.findVersionsPage({ query: { contentType: 'api::article.article' }, state: { userAbility: {} } })
  .then((page) => page.results);
expectTypeOf(versions).branded.toEqualTypeOf<
  Promise<Services.HistoryVersionResult[]> | undefined
>();
const versionTitles = versions?.then((results) => results.map(({ data: { title } }) => title));
// @ts-expect-error Version values are `unknown`, not `any`.
versionTitles satisfies Promise<string[]> | undefined;
expectTypeOf(app.plugin('content-manager').service('lifecycles')?.destroy()).branded.toEqualTypeOf<
  Promise<void> | undefined
>();

expectTypeOf(
  app.plugin('content-manager').controller('collection-types').findOne
).branded.toEqualTypeOf<Core.ControllerHandler>();
expectTypeOf(
  app.controller('plugin::content-manager.components').findComponents
).branded.toEqualTypeOf<Core.ControllerHandler>();
expectTypeOf(
  app.controller('plugin::content-manager.content-types').findContentTypes
).branded.toEqualTypeOf<Core.ControllerHandler>();
expectTypeOf(
  app.controller('plugin::content-manager.init').getInitData
).branded.toEqualTypeOf<Core.ControllerHandler>();
expectTypeOf(
  app.controller('plugin::content-manager.relations').findExisting
).branded.toEqualTypeOf<Core.ControllerHandler>();
expectTypeOf(
  app.controller('plugin::content-manager.single-types').createOrUpdate
).branded.toEqualTypeOf<Core.ControllerHandler>();
expectTypeOf(
  app.controller('plugin::content-manager.uid').generateUID
).branded.toEqualTypeOf<Core.ControllerHandler>();
expectTypeOf(
  app.controller('plugin::content-manager.homepage').getCountDocuments
).branded.toEqualTypeOf<Core.ControllerHandler>();
expectTypeOf(
  app.plugin('content-manager').controller('preview').getPreviewScript
).branded.toEqualTypeOf<Core.ControllerHandler>();
// @ts-expect-error Feature controller contracts are hand-written: no arbitrary actions.
app.controller('plugin::content-manager.homepage').getRecentDocument satisfies unknown;
expectTypeOf(
  app.controller('plugin::content-manager.history-version')?.findMany
).branded.toEqualTypeOf<Core.ControllerHandler | undefined>();
// @ts-expect-error The history version contract is hand-written: no arbitrary actions.
app.controller('plugin::content-manager.history-version')?.findVersions satisfies unknown;
// @ts-expect-error Registered controller actions reject typos.
app.plugin('content-manager').controller('collection-types').findOn satisfies unknown;

({
  type: 'admin',
  routes: [
    {
      method: 'GET',
      path: '/init',
      handler: 'init.getInitData',
      config: {
        policies: [
          'admin::isAuthenticatedAdmin',
          'hasPermissions',
          {
            name: 'hasPermissions',
            config: { actions: ['plugin::content-manager.explorer.read'], hasAtLeastOne: true },
          },
        ],
      },
    },
  ],
}) satisfies Core.RouterInputFor<Controllers.RegisteredControllers, 'plugin::content-manager'>;
({
  type: 'admin',
  // @ts-expect-error Feature routes are checked against the feature controller contracts.
  routes: [{ method: 'GET', path: '/', handler: 'homepage.getRecentDocument' }],
}) satisfies Core.RouterInputFor<Controllers.RegisteredControllers, 'plugin::content-manager'>;
({
  type: 'admin',
  routes: [
    {
      method: 'PUT',
      path: '/history-versions/:versionId/restore',
      handler: 'history-version.restoreVersion',
    },
  ],
}) satisfies Core.RouterInputFor<Controllers.RouteControllers, 'plugin::content-manager'>;
({
  type: 'admin',
  // @ts-expect-error History routes are checked against the history version contract.
  routes: [{ method: 'PUT', path: '/', handler: 'history-version.restore' }],
}) satisfies Core.RouterInputFor<Controllers.RouteControllers, 'plugin::content-manager'>;
({
  // @ts-expect-error Relative policy references enforce the registered boolean option.
  policies: [{ name: 'hasPermissions', config: { hasAtLeastOne: 'yes' } }],
}) satisfies Core.RouteConfigFor<'plugin::content-manager'>;
({
  // @ts-expect-error The complete policy inventory rejects unknown relative policy names.
  policies: ['hasPermission'],
}) satisfies Core.RouteConfigFor<'plugin::content-manager'>;

// Services and controllers outside this adoption slice have no members; explicit generics remain.
// @ts-expect-error Unregistered services resolve to `unknown`.
app.plugin('content-manager').service('unregistered').anything();
// @ts-expect-error Unregistered controllers resolve to `unknown`.
app.plugin('content-manager').controller('unregistered').anything satisfies unknown;
app.plugin('content-manager').service<{ custom(): void }>('unregistered').custom();
