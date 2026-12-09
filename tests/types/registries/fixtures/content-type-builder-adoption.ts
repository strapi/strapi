// @program settings.d.ts
import { expectTypeOf } from 'expect-type';
import type { Core, Struct } from '@strapi/strapi';
import type {
  ApiHandlerService,
  BuilderService,
  ComponentCategoriesService,
  ComponentHandler,
  ComponentsService,
  ContentStructureService,
  ContentTypeHandler,
  ContentTypesService,
  Controllers,
  SchemaController,
  SchemaService,
} from '@strapi/content-type-builder/strapi-server';

declare const app: Core.Strapi;
declare const context: Parameters<Core.ControllerHandler>[0];
declare const next: Parameters<Core.ControllerHandler>[1];

const apiHandler = app.plugin('content-type-builder').service('api-handler');
expectTypeOf(apiHandler).toEqualTypeOf<ApiHandlerService>();
expectTypeOf(apiHandler.finalize('api::article.article')).toEqualTypeOf<Promise<void>>();
// @ts-expect-error API folders are backed up by content type uid.
apiHandler.backup(1);

const builder = app.service('plugin::content-type-builder.builder');
expectTypeOf(builder).toEqualTypeOf<BuilderService>();
expectTypeOf(builder.getReservedNames().models).toEqualTypeOf<string[]>();
// @ts-expect-error Registered services have no arbitrary members.
builder.missing();

const categories = app.plugin('content-type-builder').service('component-categories');
expectTypeOf(categories).toEqualTypeOf<ComponentCategoriesService>();
const renamed = categories.editCategory('shared', { name: 'common' });
expectTypeOf(renamed).toEqualTypeOf<Promise<string | undefined>>();
// @ts-expect-error An unchanged name resolves to `undefined`.
renamed satisfies Promise<string>;

const contentStructure = app.service('plugin::content-type-builder.content-structure');
expectTypeOf(contentStructure).toEqualTypeOf<ContentStructureService>();
expectTypeOf(
  contentStructure.commitFromUpdate({
    incomingStructure: undefined,
    deletedUids: new Set(['api::article.article']),
  })
).toEqualTypeOf<Promise<boolean>>();
// @ts-expect-error Deleted uids are a set.
contentStructure.commitFromUpdate({ deletedUids: ['api::article.article'] });

const contentTypes = app.plugin('content-type-builder').service('content-types');
expectTypeOf(contentTypes).toEqualTypeOf<ContentTypesService>();
const created = contentTypes.createContentType({
  contentType: {
    displayName: 'Article',
    singularName: 'article',
    pluralName: 'articles',
    attributes: { title: { type: 'string' } },
  },
});
expectTypeOf(created).toEqualTypeOf<Promise<ContentTypeHandler>>();
created.then((handler) => {
  // @ts-expect-error Mutation results have no handler methods.
  handler.rollback();
});
expectTypeOf(
  app
    .service('plugin::content-type-builder.content-types')
    .formatContentType(app.contentType('api::article.article')).schema.visible
).toEqualTypeOf<boolean>();
contentTypes.createContentType({
  // @ts-expect-error A content type payload sends its attributes.
  contentType: { displayName: 'Tag', singularName: 'tag', pluralName: 'tags' },
});

const components = app.plugin('content-type-builder').service('components');
expectTypeOf(components).toEqualTypeOf<ComponentsService>();
expectTypeOf(
  components.createComponent({
    component: {
      category: 'shared',
      displayName: 'Seo',
      attributes: { title: { type: 'string' } },
    },
  })
).toEqualTypeOf<Promise<ComponentHandler>>();
declare const seo: Struct.ComponentSchema;
expectTypeOf(
  app.service('plugin::content-type-builder.components').formatComponent(seo).schema.description
).toEqualTypeOf<string>();
// @ts-expect-error An update sends the builder payload, with the `info` fields at the top level.
components.editComponent('shared.seo', { component: seo });

const schema = app.service('plugin::content-type-builder.schema');
expectTypeOf(schema).toEqualTypeOf<SchemaService>();
expectTypeOf(schema.renameAttribute('api::article.article', 'title', 'heading')).toEqualTypeOf<
  Promise<void>
>();

// `updateSchema` takes a schema update as the controller's validation returns it, with `options` and
// `pluginOptions` defaulted to `{}`. A plugin that calls the service directly can send neither: the
// contract rejects that payload, and a type argument on the lookup types the call instead.
type PluginContentType = {
  action: 'create';
  uid: 'api::tag.tag';
  displayName: string;
  singularName: string;
  pluralName: string;
  kind: 'collectionType';
  draftAndPublish: boolean;
  attributes: [];
};
declare const tagCreate: PluginContentType;
expectTypeOf(
  schema.updateSchema({
    components: [],
    contentTypes: [{ ...tagCreate, options: {}, pluginOptions: {} }],
  })
).toEqualTypeOf<Promise<void>>();
// @ts-expect-error The contract takes the validated payload, with the defaults filled in.
schema.updateSchema({ components: [], contentTypes: [tagCreate] });
type PluginSchemaService = {
  updateSchema(schema: { components: []; contentTypes: PluginContentType[] }): Promise<void>;
};
// A type argument must extend the registered contract, which this one does not: fill in the
// defaults instead.
app
  .plugin('content-type-builder')
  .service<PluginSchemaService>('schema')
  // @ts-expect-error The type argument must extend the registered contract of `plugin::content-type-builder.schema`.
  .updateSchema({ components: [], contentTypes: [tagCreate] });
app
  .service<PluginSchemaService>('plugin::content-type-builder.schema')
  // @ts-expect-error The root lookup refuses it too.
  .updateSchema({ components: [], contentTypes: [tagCreate] });
app.eventHub.on('component.delete', ({ component }) => {
  // The payload reads the builder's component map, so it may be `undefined`.
  if (component === undefined) {
    return;
  }

  expectTypeOf(component.category).toEqualTypeOf<string | undefined>();
  // @ts-expect-error Event payloads have no handler methods.
  component.rollback();
});

app.plugin('content-type-builder').controller('content-types').getContentType(context, next);
app.controller('plugin::content-type-builder.components').updateComponent(context, next);
expectTypeOf(
  app.plugin('content-type-builder').controller('schema')
).toEqualTypeOf<SchemaController>();
// @ts-expect-error Registry controller actions do not accept misspelled names.
app.controller('plugin::content-type-builder.builder').getReservedName(context, next);

({
  type: 'admin',
  routes: [{ method: 'GET', path: '/schema', handler: 'schema.getSchema' }],
}) satisfies Core.RouterInputFor<Controllers, 'plugin::content-type-builder'>;
({
  type: 'admin',
  // @ts-expect-error Route actions are checked against the controller contracts.
  routes: [{ method: 'GET', path: '/schema', handler: 'schema.getSchemas' }],
}) satisfies Core.RouterInputFor<Controllers, 'plugin::content-type-builder'>;
