import { getDocumentLocales, getProhibitedCloningFields } from '../clone';

import type { DocumentMetadata } from '../../../../shared/contracts/collection-types';
import type { Document } from '../../hooks/useDocument';
import type { Schema } from '@strapi/types';

describe('getProhibitedCloningFields', () => {
  it('finds the unique fields and the relations a duplicate would take from the entry', () => {
    const attributes: Record<string, Schema.Attribute.AnyAttribute> = {
      title: { type: 'string' },
      code: { type: 'string', unique: true },
      slug: { type: 'uid', targetField: 'title' },
      author: {
        type: 'relation',
        relation: 'manyToOne',
        target: 'api::author.author',
        inversedBy: 'articles',
      },
      cover: { type: 'relation', relation: 'oneToOne', target: 'api::image.image' },
      reviews: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'api::review.review',
        mappedBy: 'article',
      },
      seo: { type: 'component', component: 'shared.seo', repeatable: false },
      blocks: { type: 'dynamiczone', components: ['blocks.hero'] },
    };

    expect(
      getProhibitedCloningFields(attributes, {
        'shared.seo': {
          attributes: { canonical: { type: 'string', unique: true } },
          info: { displayName: 'Seo' },
        },
        'blocks.hero': {
          attributes: { anchor: { type: 'uid' } },
          info: { displayName: 'Hero' },
        },
      })
    ).toEqual([
      [['code'], 'unique'],
      [['slug'], 'unique'],
      [['reviews'], 'relation'],
      [['seo', 'canonical'], 'unique'],
      [['blocks', 'Hero', 'anchor'], 'unique'],
    ]);
  });
});

describe('getDocumentLocales', () => {
  it('reads the other locales from the edit view metadata', () => {
    const meta = { availableLocales: [{ locale: 'fr' }, { locale: 'it' }] } as DocumentMetadata;

    const document = { id: 1, documentId: 'doc-1', locale: 'en' } as Document;

    expect(getDocumentLocales(document, meta)).toEqual(['en', 'fr', 'it']);
  });

  it('reads the other locales from a list row', () => {
    const row = { locale: 'fr', localizations: [{ locale: 'en' }] } as unknown as Document;

    expect(getDocumentLocales(row)).toEqual(['fr', 'en']);
  });

  it('has no locales for a content type that is not localized', () => {
    expect(getDocumentLocales({ documentId: 'doc-1' } as Document)).toEqual([]);
  });
});
