// @program
/* oxlint-disable typescript/prefer-namespace-keyword -- what applications write */
// Readonly arrays in Document Service params without strict types: develop's params, which reject
// them. Its own program. Each form is accepted with strict types (`document-readonly.ts`); the
// mutable controls compile in both.
import type { Core, Schema, Struct } from '@strapi/strapi';

interface ItemSchema extends Struct.CollectionTypeSchema {
  collectionName: 'readonly_items';
  info: { singularName: 'item'; pluralName: 'items'; displayName: 'Item' };
  options: { draftAndPublish: true };
  attributes: {
    title: Schema.Attribute.String;
    rank: Schema.Attribute.Integer;
    tags: Schema.Attribute.Relation<'oneToMany', 'api::tag.tag'>;
    cover: Schema.Attribute.Media<'images'>;
  };
}

interface TagSchema extends Struct.CollectionTypeSchema {
  collectionName: 'readonly_tags';
  info: { singularName: 'tag'; pluralName: 'tags'; displayName: 'Tag' };
  options: { draftAndPublish: false };
  attributes: { name: Schema.Attribute.String };
}

declare module '@strapi/strapi' {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  export module Public {
    export interface ContentTypeSchemas {
      'api::item.item': ItemSchema;
      'api::tag.tag': TagSchema;
    }
  }
}

declare const app: Core.Strapi;
const items = app.documents('api::item.item');

const populateTuple = ['tags', 'cover'] as const;
const populateArray: readonly ('tags' | 'cover')[] = ['tags', 'cover'];
const fieldsTuple = ['title'] as const;
const nestedPopulate = { tags: { fields: ['name'] } } as const;
const publishedParams = { populate: ['tags'], fields: ['title'], status: 'published' } as const;
const sortTuple = ['title:asc'] as const;
const titles = ['a', 'b'] as const;
const tagIds = ['t1', 't2'] as const;

// @ts-expect-error A readonly populate tuple is strict-only.
void items.findMany({ populate: populateTuple });
// @ts-expect-error A readonly populate array is strict-only.
void items.findMany({ populate: populateArray });
// @ts-expect-error A readonly fields tuple is strict-only.
void items.findMany({ fields: fieldsTuple });
// @ts-expect-error A readonly nested populate is strict-only.
void items.findMany({ populate: nestedPopulate });
// @ts-expect-error A whole `as const` params object is strict-only.
void items.findMany(publishedParams);
// @ts-expect-error A readonly sort tuple is strict-only.
void items.findMany({ sort: sortTuple });
// @ts-expect-error A readonly `$in` tuple is strict-only.
void items.findMany({ filters: { title: { $in: titles } } });
// @ts-expect-error A readonly `set` tuple is strict-only.
void items.update({ documentId: 'a', data: { tags: { set: tagIds } } });
// @ts-expect-error A readonly `connect` tuple is strict-only.
void items.update({ documentId: 'a', data: { tags: { connect: tagIds } } });

// Mutable controls.
void items.findMany({ populate: ['tags', 'cover'] });
void items.findMany({ fields: ['title'], populate: { tags: { fields: ['name'] } } });
void items.findMany({ populate: ['tags'], fields: ['title'], status: 'published' });
void items.findMany({ sort: ['title:asc'], filters: { title: { $in: ['a', 'b'] } } });
void items.update({ documentId: 'a', data: { tags: { set: ['t1'], connect: ['t2'] } } });
