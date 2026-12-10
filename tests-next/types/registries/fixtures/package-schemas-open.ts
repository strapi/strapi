// @program settings.d.ts package-schemas.d.ts
// Strict mode with package schemas and no generated ones, as plugin code compiled alone sees it:
// declared UIDs are precise, every other UID stays generic.
import { expectTypeOf } from 'expect-type';
import type { Core, Internal, Modules, Schema, UID, Utils } from '@strapi/strapi';

declare const app: Core.Strapi;

// Operands wrapped in a tuple: TypeScript's error type (an unresolved type, printed as `any`)
// would otherwise make the comparison true for any other operand.
type Equal<T, U> =
  (<V>() => V extends [T] ? 1 : 2) extends <V>() => V extends [U] ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
type Declared = Strapi.Registries.PackageContentTypeSchemas;

const productFindFirst = () =>
  app.documents('plugin::catalog.product').findFirst({ populate: ['tags'] });
declare const product: Awaited<ReturnType<typeof productFindFirst>>;
const userFindFirst = () => app.documents('admin::user').findFirst();
// An `any` UID, such as a value read from `ctx.params`, matches no declared schema.
declare const anyUid: any;
const anyFindFirst = () => app.documents(anyUid).findFirst();

declare const checks: [
  Expect<Equal<Schema.ContentType<'plugin::catalog.product'>, Declared['plugin::catalog.product']>>,
  // The UID union stays open: other content types keep the generic UID.
  Expect<Equal<UID.ContentType, Internal.UID.ContentType>>,
  Expect<Equal<Utils.Constants.AreSchemaRegistriesExtended, false>>,
  Expect<Equal<Utils.Constants.IsSchemaRegistered<'plugin::catalog.product'>, true>>,
  Expect<Equal<Utils.Constants.IsSchemaRegistered<'admin::user'>, false>>,
  Expect<Equal<Modules.Documents.Document<'admin::user'>, Modules.Documents.AnyDocument>>,
  Expect<Equal<Awaited<ReturnType<typeof userFindFirst>>, Modules.Documents.AnyDocument | null>>,
  Expect<Equal<Utils.Constants.IsSchemaRegistered<any>, false>>,
  Expect<Equal<Modules.Documents.Document<any>, Modules.Documents.AnyDocument>>,
  Expect<Equal<Awaited<ReturnType<typeof anyFindFirst>>, Modules.Documents.AnyDocument | null>>,
];
checks satisfies unknown;

if (product !== null) {
  expectTypeOf(product.name).branded.toEqualTypeOf<string | null>();
  // Loose on purpose: the fixture checks the attribute it reads from each component.
  expectTypeOf(product.tags).not.toBeAny();
  expectTypeOf(product.tags).toExtend<Array<{ label?: string | null }>>();
  // @ts-expect-error Not an attribute of plugin::catalog.product.
  void product.missing;
}
// @ts-expect-error Filters are checked against the declared schema.
void app.documents('plugin::catalog.product').findMany({ filters: { missing: { $eq: 1 } } });
// @ts-expect-error Writes are checked against the declared schema.
void app.documents('plugin::catalog.tag').create({ data: { missing: 'x' } });

// Content types no package declares accept any attribute.
void app.documents('api::article.article').findMany({ filters: { anything: { $eq: 1 } } });
const collectionType: UID.CollectionType = 'admin::user';
// Loose on purpose: the package declares its own UID pattern; the fixture reads it as a string.
expectTypeOf(collectionType).not.toBeAny();
expectTypeOf(collectionType).toExtend<string>();
export {};
