import { createMetadata } from '../../metadata';
import { metadataToSchema } from '../schema';
import type { Model } from '../../types';

const models = [
  {
    uid: 'api::article.article',
    tableName: 'articles',
    singularName: 'article',
    attributes: {
      id: { type: 'increments' },
      title: { type: 'string' },
      author: {
        type: 'relation',
        relation: 'manyToOne',
        target: 'api::author.author',
        useJoinTable: false,
      },
    },
  },
  {
    uid: 'api::author.author',
    tableName: 'authors',
    singularName: 'author',
    attributes: { id: { type: 'increments' }, name: { type: 'string' } },
  },
] as unknown as Model[];

describe('metadataToSchema', () => {
  test('builds the same schema each time, without changing the metadata', () => {
    const metadata = createMetadata(models);

    const first = metadataToSchema(metadata);
    const second = metadataToSchema(metadata);

    expect(second).toEqual(first);
    expect(first.tables.find((t) => t.name === 'articles')?.foreignKeys).toHaveLength(1);
  });
});
