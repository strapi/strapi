// @program strapi-strict.d.ts
// Readonly arrays in Document Service params with strict types: `as const` tuples, `readonly X[]`
// annotations and whole `as const` params objects. Its own program, with the contracts of the bundled
// packages (`strapi-strict.d.ts`). A readonly `populate` or `fields` gives the result of its mutable
// copy. Without strict types, these forms stay rejected (`document-readonly-permissive.ts`).
import type { Core, Data, Schema, Struct } from '@strapi/strapi';

interface ItemSchema extends Struct.CollectionTypeSchema {
  collectionName: 'readonly_items';
  info: { singularName: 'item'; pluralName: 'items'; displayName: 'Item' };
  options: { draftAndPublish: true };
  attributes: {
    title: Schema.Attribute.String;
    rank: Schema.Attribute.Integer;
    publishedAt: Schema.Attribute.DateTime;
    tags: Schema.Attribute.Relation<'oneToMany', 'api::tag.tag'>;
    cover: Schema.Attribute.Media<'images'>;
    gallery: Schema.Attribute.Media<'images', true>;
  };
}

interface TagSchema extends Struct.CollectionTypeSchema {
  collectionName: 'readonly_tags';
  info: { singularName: 'tag'; pluralName: 'tags'; displayName: 'Tag' };
  options: { draftAndPublish: false };
  attributes: { name: Schema.Attribute.String };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface AppContentTypeSchemas {
        'api::item.item': ItemSchema;
        'api::tag.tag': TagSchema;
      }
    }
  }
}

declare const app: Core.Strapi;
const items = app.documents('api::item.item');

// Operands wrapped in a tuple: TypeScript's error type (an unresolved type, printed as `any`)
// would otherwise make the comparison true for any other operand.
type Equal<T, U> =
  (<V>() => V extends [T] ? 1 : 2) extends <V>() => V extends [U] ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
type Entry<T> = Awaited<T> extends (infer TItem)[] ? TItem : Awaited<T>;

type Tag = Data.ContentType<'api::tag.tag'>;
// A populated media: the upload file document, with its `formats` typed (`media.ts`).
type File = Schema.Attribute.MediaValue;

// Readonly forms.
const populateTuple = ['tags', 'cover'] as const;
const populateArray: readonly ('tags' | 'cover')[] = ['tags', 'cover'];
const fieldsTuple = ['title'] as const;
const nestedPopulate = { tags: { fields: ['name'] } } as const;
const publishedParams = { populate: ['tags'], fields: ['title'], status: 'published' } as const;

const byTuple = items.findMany({ populate: populateTuple });
const byArray = items.findMany({ populate: populateArray });
const byFields = items.findMany({ fields: fieldsTuple });
const byNested = items.findMany({ populate: nestedPopulate });
const byParams = items.findMany(publishedParams);
const one = items.findOne({ documentId: 'a', fields: fieldsTuple, populate: populateTuple });

// Mutable controls.
const listControl = items.findMany({ populate: ['tags', 'cover'] });
const fieldsControl = items.findMany({ fields: ['title'] });
const nestedControl = items.findMany({ populate: { tags: { fields: ['name'] } } });
const paramsControl = items.findMany({
  populate: ['tags'],
  fields: ['title'],
  status: 'published',
});

declare const checks: [
  Expect<Equal<Entry<typeof byTuple>, Entry<typeof listControl>>>,
  Expect<Equal<keyof Entry<typeof byTuple>, keyof Entry<typeof listControl>>>,
  Expect<Equal<Entry<typeof byTuple>['tags'], Tag[]>>,
  Expect<Equal<Entry<typeof byTuple>['cover'], File | null>>,

  Expect<Equal<Entry<typeof byArray>, Entry<typeof listControl>>>,

  Expect<Equal<keyof Entry<typeof byFields>, 'id' | 'documentId' | 'title'>>,
  Expect<Equal<Entry<typeof byFields>, Entry<typeof fieldsControl>>>,

  Expect<Equal<Entry<typeof byNested>, Entry<typeof nestedControl>>>,
  Expect<Equal<Entry<typeof byNested>['tags'], Tag[]>>,

  Expect<Equal<keyof Entry<typeof byParams>, 'id' | 'documentId' | 'title' | 'tags'>>,
  Expect<Equal<Entry<typeof byParams>, Entry<typeof paramsControl>>>,

  Expect<
    Equal<keyof NonNullable<Awaited<typeof one>>, 'id' | 'documentId' | 'title' | 'tags' | 'cover'>
  >,
];
checks satisfies unknown;

// The status of a whole `as const` params object is read: a published read has a `publishedAt`.
const publishedRead = items.findMany({ status: 'published' } as const);
const draftRead = items.findMany({ fields: fieldsTuple, status: 'draft' } as const);
declare const statusChecks: [
  Expect<Equal<Entry<typeof publishedRead>['publishedAt'], string>>,
  Expect<Equal<Entry<typeof draftRead>, Entry<typeof fieldsControl>>>,
];
statusChecks satisfies unknown;

// `sort` and the `$in` / `$notIn` filters take readonly arrays.
const sortTuple = ['title:asc', 'rank:desc'] as const;
const titles = ['a', 'b'] as const;
const ranks: readonly number[] = [1, 2];
void items.findMany({ sort: sortTuple });
void items.findMany({ sort: [{ title: 'asc' }] as const });
void items.findMany({ filters: { title: { $in: titles }, rank: { $notIn: ranks } } });
void items.findMany({ filters: { id: { $in: [1, 2] as const } } });

// Relation and multiple media inputs take readonly arrays in `set`, `connect` and `disconnect`.
const tagIds = ['t1', 't2'] as const;
const tagDocuments = [{ documentId: 't1' }, { documentId: 't2', locale: 'en' }] as const;
void items.update({ documentId: 'a', data: { tags: { set: tagIds } } });
void items.update({ documentId: 'a', data: { tags: { set: tagDocuments } } });
void items.update({ documentId: 'a', data: { tags: { connect: tagIds, disconnect: tagIds } } });
void items.update({
  documentId: 'a',
  data: { tags: { connect: [{ documentId: 't1', position: { end: true } }] as const } },
});
void items.update({ documentId: 'a', data: { gallery: { connect: [1, 2] as const } } });

// Readonly arrays keep the checks of their mutable copies.
// @ts-expect-error `'name'` is not an attribute of the item.
void items.findMany({ populate: ['name'] as const });
// @ts-expect-error `'tags'` is populatable, not a scalar field.
void items.findMany({ fields: ['tags'] as const });
// @ts-expect-error The wildcard is not accepted in an array, readonly or not.
void items.findMany({ populate: ['*'] as const });
// @ts-expect-error `'name'` is not an attribute of the item.
void items.findMany({ sort: ['name:asc'] as const });
// @ts-expect-error A `title` filter takes strings.
void items.findMany({ filters: { title: { $in: [1] as const } } });
// @ts-expect-error A relation `connect` takes IDs or `{ id }` / `{ documentId }` objects.
void items.update({ documentId: 'a', data: { tags: { connect: [true] as const } } });
