import { describe, it, expect, beforeEach } from 'vitest';

import createSchemaHandler from '../schema-handler';
import createContentTypeBuilder from '../content-type-builder';
import createBuilder from '../index';

describe('content-type-builder setRelation', () => {
  it('preserves required on the target attribute when regenerating a bidirectional inverse', () => {
    const articleUid = 'api::article.article';
    const categoryUid = 'api::category.category';

    const article = createSchemaHandler({
      uid: articleUid,
      dir: '/tmp',
      filename: 'schema.json',
      schema: {
        kind: 'collectionType',
        collectionName: 'articles',
        info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
        options: {},
        attributes: {
          categories: {
            type: 'relation',
            relation: 'manyToMany',
            target: categoryUid,
            inversedBy: 'articles',
            required: true,
          },
        },
      } as any,
    });

    const category = createSchemaHandler({
      uid: categoryUid,
      dir: '/tmp',
      filename: 'schema.json',
      schema: {
        kind: 'collectionType',
        collectionName: 'categories',
        info: { singularName: 'category', pluralName: 'categories', displayName: 'Category' },
        options: {},
        attributes: {
          articles: {
            type: 'relation',
            relation: 'manyToMany',
            target: articleUid,
            mappedBy: 'categories',
          },
        },
      } as any,
    });

    const builder = {
      contentTypes: new Map([
        [articleUid, article],
        [categoryUid, category],
      ]),
      ...createContentTypeBuilder(),
    };

    // When both sides are in the payload, editing Category regenerates Article.categories
    builder.setRelation({
      key: 'articles',
      uid: categoryUid,
      attribute: {
        type: 'relation',
        relation: 'manyToMany',
        target: articleUid,
        targetAttribute: 'categories',
        dominant: false,
      },
    });

    expect(article.getAttribute('categories')).toMatchObject({
      type: 'relation',
      relation: 'manyToMany',
      target: categoryUid,
      inversedBy: 'articles',
      required: true,
    });
  });

  it('does not inherit required onto the inverse from the source attribute', () => {
    const articleUid = 'api::article.article';
    const categoryUid = 'api::category.category';

    const article = createSchemaHandler({
      uid: articleUid,
      dir: '/tmp',
      filename: 'schema.json',
      schema: {
        kind: 'collectionType',
        collectionName: 'articles',
        info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
        options: {},
        attributes: {
          categories: {
            type: 'relation',
            relation: 'manyToMany',
            target: categoryUid,
            inversedBy: 'articles',
            required: true,
          },
        },
      } as any,
    });

    const category = createSchemaHandler({
      uid: categoryUid,
      dir: '/tmp',
      filename: 'schema.json',
      schema: {
        kind: 'collectionType',
        collectionName: 'categories',
        info: { singularName: 'category', pluralName: 'categories', displayName: 'Category' },
        options: {},
        attributes: {
          articles: {
            type: 'relation',
            relation: 'manyToMany',
            target: articleUid,
            mappedBy: 'categories',
          },
        },
      } as any,
    });

    const builder = {
      contentTypes: new Map([
        [articleUid, article],
        [categoryUid, category],
      ]),
      ...createContentTypeBuilder(),
    };

    builder.setRelation({
      key: 'categories',
      uid: articleUid,
      attribute: {
        type: 'relation',
        relation: 'manyToMany',
        target: categoryUid,
        targetAttribute: 'articles',
        dominant: true,
        required: true,
      },
    });

    expect(category.getAttribute('articles').required).toBeUndefined();
  });
});

describe('content-type-builder editContentType with renamed relations', () => {
  const articleUid = 'api::article.article';
  const categoryUid = 'api::category.category';

  const contentType = (uid: string, singularName: string, attributes: Record<string, unknown>) => ({
    uid,
    apiName: singularName,
    modelName: singularName,
    info: { singularName, pluralName: `${singularName}s`, displayName: singularName },
    __schema__: {
      kind: 'collectionType',
      collectionName: `${singularName}s`,
      info: { singularName, pluralName: `${singularName}s`, displayName: singularName },
      options: {},
      attributes,
    },
  });

  beforeEach(() => {
    (global as any).strapi = {
      dirs: { app: { api: '/app/src/api', components: '/app/src/components' } },
      components: {},
      contentTypes: {
        [articleUid]: contentType(articleUid, 'article', {
          categories: {
            type: 'relation',
            relation: 'manyToMany',
            target: categoryUid,
            inversedBy: 'articles',
          },
          related: {
            type: 'relation',
            relation: 'manyToMany',
            target: articleUid,
            inversedBy: 'relatedBy',
          },
          relatedBy: {
            type: 'relation',
            relation: 'manyToMany',
            target: articleUid,
            mappedBy: 'related',
          },
        }),
        [categoryUid]: contentType(categoryUid, 'category', {
          articles: {
            type: 'relation',
            relation: 'manyToMany',
            target: articleUid,
            mappedBy: 'categories',
          },
        }),
      },
    };
  });

  const edit = (uid: string, attributes: Record<string, unknown>, renames: unknown[]) => {
    const builder = createBuilder();
    builder.editContentType({
      uid,
      kind: 'collectionType',
      displayName: uid,
      draftAndPublish: false,
      renames,
      attributes,
    });
    return builder;
  };

  it('keeps the inverse side inverse when it is renamed', () => {
    const builder = edit(
      categoryUid,
      {
        posts: {
          type: 'relation',
          relation: 'manyToMany',
          target: articleUid,
          targetAttribute: 'categories',
        },
      },
      [{ oldName: 'articles', newName: 'posts' }]
    );

    const category = builder.contentTypes.get(categoryUid).schema.attributes;
    const article = builder.contentTypes.get(articleUid).schema.attributes;

    expect(category).not.toHaveProperty('articles');
    expect(category.posts).toMatchObject({ mappedBy: 'categories' });
    expect(category.posts).not.toHaveProperty('inversedBy');
    expect(article.categories).toMatchObject({ inversedBy: 'posts' });
    expect(article.categories).not.toHaveProperty('mappedBy');
  });

  it('keeps the owning side dominant when it is renamed', () => {
    const builder = edit(
      articleUid,
      {
        sections: {
          type: 'relation',
          relation: 'manyToMany',
          target: categoryUid,
          targetAttribute: 'articles',
        },
      },
      [
        { oldName: 'categories', newName: 'tmp' },
        { oldName: 'tmp', newName: 'sections' },
      ]
    );

    const category = builder.contentTypes.get(categoryUid).schema.attributes;
    const article = builder.contentTypes.get(articleUid).schema.attributes;

    expect(article.sections).toMatchObject({ inversedBy: 'articles' });
    expect(article.sections).not.toHaveProperty('mappedBy');
    expect(category.articles).toMatchObject({ mappedBy: 'sections' });
  });

  it.each([
    ['owning', 'related', 'linked', { linked: 'inversedBy', relatedBy: 'mappedBy' }],
    ['inverse', 'relatedBy', 'linkedBy', { related: 'inversedBy', linkedBy: 'mappedBy' }],
  ])(
    'keeps ownership when the %s side of a self-referencing relation is renamed',
    (_label, oldName, newName, expected) => {
      const [owner, inverse] = Object.keys(expected);
      const selfRelation = (targetAttribute: string) => ({
        type: 'relation',
        relation: 'manyToMany',
        target: articleUid,
        targetAttribute,
      });

      const builder = edit(
        articleUid,
        {
          categories: {
            type: 'relation',
            relation: 'manyToMany',
            target: categoryUid,
            targetAttribute: 'articles',
          },
          [owner]: selfRelation(inverse),
          [inverse]: selfRelation(owner),
        },
        [{ oldName, newName }]
      );

      const article = builder.contentTypes.get(articleUid).schema.attributes;

      expect(article[owner]).toMatchObject({ inversedBy: inverse });
      expect(article[owner]).not.toHaveProperty('mappedBy');
      expect(article[inverse]).toMatchObject({ mappedBy: owner });
      expect(article[inverse]).not.toHaveProperty('inversedBy');
    }
  );
});

describe('content-type-builder editContentType with retargeted relations', () => {
  const bookUid = 'api::book.book';
  const shelfUid = 'api::shelf.shelf';
  const bookcaseUid = 'api::bookcase.bookcase';
  const magazineUid = 'api::magazine.magazine';

  const oppositeRelation = {
    manyToOne: 'oneToMany',
    oneToOne: 'oneToOne',
    manyToMany: 'manyToMany',
  } as const;

  type OwnerRelation = keyof typeof oppositeRelation;

  const contentType = (uid: string, singularName: string, attributes: Record<string, unknown>) => ({
    uid,
    apiName: singularName,
    modelName: singularName,
    info: { singularName, pluralName: `${singularName}s`, displayName: singularName },
    __schema__: {
      kind: 'collectionType',
      collectionName: `${singularName}s`,
      info: { singularName, pluralName: `${singularName}s`, displayName: singularName },
      options: {},
      attributes,
    },
  });

  const relation = (kind: string, target: string, targetAttribute: string) => ({
    type: 'relation',
    relation: kind,
    target,
    targetAttribute,
  });

  // Book.shelf owns the relation, Shelf.books is its inverse side
  const setStrapi = (kind: OwnerRelation) => {
    (global as any).strapi = {
      dirs: { app: { api: '/app/src/api', components: '/app/src/components' } },
      components: {},
      contentTypes: {
        [bookUid]: contentType(bookUid, 'book', {
          title: { type: 'string' },
          shelf: { type: 'relation', relation: kind, target: shelfUid, inversedBy: 'books' },
        }),
        [bookcaseUid]: contentType(bookcaseUid, 'bookcase', { name: { type: 'string' } }),
        [magazineUid]: contentType(magazineUid, 'magazine', { title: { type: 'string' } }),
        [shelfUid]: contentType(shelfUid, 'shelf', {
          name: { type: 'string' },
          books: {
            type: 'relation',
            relation: oppositeRelation[kind],
            target: bookUid,
            mappedBy: 'shelf',
          },
        }),
      },
    };
  };

  // Every order in which the update-schema payload can list the edited types
  const permutations = <T>(items: T[]): T[][] =>
    items.length <= 1
      ? [items]
      : items.flatMap((item, index) =>
          permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
            item,
            ...rest,
          ])
        );

  const editAll = (edits: Record<string, Record<string, unknown>>, order: string[]) => {
    const builder = createBuilder();
    order.forEach((uid) => {
      builder.editContentType({
        uid,
        kind: 'collectionType',
        displayName: uid,
        draftAndPublish: false,
        attributes: edits[uid],
      });
    });
    // The check that runs before the schema files are written
    builder.assertRelationPairs();
    return builder;
  };

  const attributesOf = (builder: any, uid: string) =>
    builder.contentTypes.get(uid).schema.attributes;

  // Same rule as the database boot check: both sides target each other, and exactly one
  // side owns the relation (inversedBy) while the other points back to it (mappedBy).
  // `owner`: the side that must own the pair (inversedBy), when the test expects one
  const expectValidPair = (
    builder: any,
    [uidA, keyA]: string[],
    [uidB, keyB]: string[],
    owner?: 'first' | 'second'
  ) => {
    const a = attributesOf(builder, uidA)[keyA];
    const b = attributesOf(builder, uidB)[keyB];

    expect(a).toMatchObject({ type: 'relation', target: uidB });
    expect(b).toMatchObject({ type: 'relation', target: uidA });

    const aOwns = a.inversedBy === keyB && b.mappedBy === keyA;
    const bOwns = b.inversedBy === keyA && a.mappedBy === keyB;

    expect({ aOwns, bOwns }).toEqual(
      aOwns ? { aOwns: true, bOwns: false } : { aOwns: false, bOwns: true }
    );

    if (owner !== undefined) {
      expect({ aOwns, bOwns }).toEqual({ aOwns: owner === 'first', bOwns: owner === 'second' });
    }
  };

  describe.each(Object.keys(oppositeRelation) as OwnerRelation[])('%s owner', (kind) => {
    beforeEach(() => setStrapi(kind));

    it.each(permutations([bookUid, bookcaseUid, shelfUid]))(
      'keeps the owner when it is retargeted under its own name (%s, %s, %s)',
      (...order) => {
        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: relation(kind, bookcaseUid, 'books'),
            },
            [bookcaseUid]: {
              name: { type: 'string' },
              books: relation(oppositeRelation[kind], bookUid, 'shelf'),
            },
            [shelfUid]: { name: { type: 'string' } },
          },
          order
        );

        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
        // Book.shelf owned the pair before the save
        expectValidPair(builder, [bookUid, 'shelf'], [bookcaseUid, 'books'], 'first');
      }
    );

    it.each(permutations([bookUid, magazineUid, shelfUid]))(
      'keeps the pair when the inverse side is retargeted under its own name (%s, %s, %s)',
      (...order) => {
        const builder = editAll(
          {
            [shelfUid]: {
              name: { type: 'string' },
              books: relation(oppositeRelation[kind], magazineUid, 'shelf'),
            },
            [bookUid]: { title: { type: 'string' } },
            [magazineUid]: {
              title: { type: 'string' },
              shelf: relation(kind, shelfUid, 'books'),
            },
          },
          order
        );

        expect(attributesOf(builder, bookUid)).not.toHaveProperty('shelf');
        // Shelf.books was the inverse side before the save
        expectValidPair(builder, [shelfUid, 'books'], [magazineUid, 'shelf'], 'second');
      }
    );

    it.each(permutations([bookUid, shelfUid]))(
      'moves the owner to another inverse side on the same target (%s, %s)',
      (...order) => {
        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: relation(kind, shelfUid, 'storedBooks'),
            },
            [shelfUid]: {
              name: { type: 'string' },
              storedBooks: relation(oppositeRelation[kind], bookUid, 'shelf'),
            },
          },
          order
        );

        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'storedBooks']);
      }
    );

    it.each(permutations([bookUid, shelfUid]))(
      'keeps the owner when the save renames the inverse side (%s, %s)',
      (...order) => {
        const builder = editAll(
          {
            [bookUid]: { title: { type: 'string' }, shelf: relation(kind, shelfUid, 'tomes') },
            [shelfUid]: {
              name: { type: 'string' },
              tomes: relation(oppositeRelation[kind], bookUid, 'shelf'),
            },
          },
          order
        );

        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
        // Book.shelf owned the pair before the save
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'tomes'], 'first');
      }
    );

    it('keeps the attribute named by mappedBy when it owns another inverse side', () => {
      // Shelf.books names Book.shelf, but its owner is Book.mainShelf. Book.shelf owns
      // Shelf.archive. Both pairs boot: the database does not read the mappedBy name.
      const strapiState = (global as any).strapi;
      strapiState.contentTypes[bookUid].__schema__.attributes = {
        title: { type: 'string' },
        mainShelf: { type: 'relation', relation: kind, target: shelfUid, inversedBy: 'books' },
        shelf: {
          type: 'relation',
          relation: kind,
          target: shelfUid,
          inversedBy: 'archive',
          required: true,
        },
      };
      strapiState.contentTypes[shelfUid].__schema__.attributes = {
        name: { type: 'string' },
        books: {
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          mappedBy: 'shelf',
        },
        archive: {
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          mappedBy: 'shelf',
        },
      };

      const builder = editAll(
        {
          [shelfUid]: {
            name: { type: 'string' },
            archive: relation(oppositeRelation[kind], bookUid, 'shelf'),
          },
        },
        [shelfUid]
      );

      expect(attributesOf(builder, bookUid).shelf).toMatchObject({ required: true });
      expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'archive']);
    });

    it('removes the counterpart on the old target when only the owner is edited', () => {
      const builder = editAll(
        {
          [bookUid]: {
            title: { type: 'string' },
            shelf: relation(kind, bookcaseUid, 'books'),
          },
        },
        [bookUid]
      );

      expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
      expectValidPair(builder, [bookUid, 'shelf'], [bookcaseUid, 'books']);
    });

    it('moves the inverse side when only the inverse side is edited', () => {
      const builder = editAll(
        {
          [shelfUid]: {
            name: { type: 'string' },
            books: relation(oppositeRelation[kind], magazineUid, 'shelf'),
          },
        },
        [shelfUid]
      );

      expect(attributesOf(builder, bookUid)).not.toHaveProperty('shelf');
      expectValidPair(builder, [shelfUid, 'books'], [magazineUid, 'shelf']);
    });

    describe('when another attribute of the type takes over the counterpart name', () => {
      // Book.mainShelf, stored before Book.shelf, owns Shelf.featured. The save makes it the
      // owner of Shelf.books instead, and moves Book.shelf to Bookcase under the same
      // counterpart name.
      beforeEach(() => {
        const { contentTypes } = (global as any).strapi;
        contentTypes[bookUid].__schema__.attributes = {
          title: { type: 'string' },
          mainShelf: { type: 'relation', relation: kind, target: shelfUid, inversedBy: 'featured' },
          shelf: { type: 'relation', relation: kind, target: shelfUid, inversedBy: 'books' },
        };
        contentTypes[shelfUid].__schema__.attributes = {
          ...contentTypes[shelfUid].__schema__.attributes,
          featured: {
            type: 'relation',
            relation: oppositeRelation[kind],
            target: bookUid,
            mappedBy: 'mainShelf',
          },
        };
      });

      const bookEdit = {
        title: { type: 'string' },
        mainShelf: relation(kind, shelfUid, 'books'),
        shelf: relation(kind, bookcaseUid, 'books'),
      };

      it('keeps the counterpart taken over in a single content type edit', () => {
        const builder = editAll({ [bookUid]: bookEdit }, [bookUid]);

        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('featured');
        expectValidPair(builder, [bookUid, 'mainShelf'], [shelfUid, 'books']);
        expectValidPair(builder, [bookUid, 'shelf'], [bookcaseUid, 'books']);
      });

      it.each(permutations([bookUid, bookcaseUid, shelfUid]))(
        'keeps the counterpart taken over in a save of both sides (%s, %s, %s)',
        (...order) => {
          const builder = editAll(
            {
              [bookUid]: bookEdit,
              [bookcaseUid]: {
                name: { type: 'string' },
                books: relation(oppositeRelation[kind], bookUid, 'shelf'),
              },
              [shelfUid]: {
                name: { type: 'string' },
                books: relation(oppositeRelation[kind], bookUid, 'mainShelf'),
              },
            },
            order
          );

          expect(attributesOf(builder, shelfUid)).not.toHaveProperty('featured');
          expectValidPair(builder, [bookUid, 'mainShelf'], [shelfUid, 'books']);
          expectValidPair(builder, [bookUid, 'shelf'], [bookcaseUid, 'books']);
        }
      );
    });

    it.each([
      ['no attribute', undefined],
      [
        'a relation to another type with the same counterpart name',
        relation(kind, bookcaseUid, 'books'),
      ],
    ])(
      'removes the inverse side whose mappedBy names %s when its owner is deleted',
      (_label, legacyShelf) => {
        // The database pairs Shelf.books with its owner Book.shelf: the mappedBy name is not
        // read, and Book.legacyShelf does not claim Shelf.books
        const { contentTypes } = (global as any).strapi;
        contentTypes[shelfUid].__schema__.attributes.books.mappedBy = 'legacyShelf';

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              ...(legacyShelf === undefined ? {} : { legacyShelf }),
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
      }
    );

    // A oneToMany inverse side cannot have inversedBy
    it.skipIf(kind === 'manyToOne')(
      'removes a counterpart that also has inversedBy pointing back when the owner is deleted',
      () => {
        // Both sides own the pair: the state a one-way oneToOne or manyToMany relation made
        // two-way in a single content type edit writes
        const { contentTypes } = (global as any).strapi;
        contentTypes[shelfUid].__schema__.attributes.books = {
          type: 'relation',
          relation: kind,
          target: bookUid,
          inversedBy: 'shelf',
        };

        const builder = editAll({ [bookUid]: { title: { type: 'string' } } }, [bookUid]);

        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
      }
    );

    describe('with a body in the stored format (inversedBy or mappedBy, no targetAttribute)', () => {
      const otherKind = kind === 'manyToMany' ? 'oneToOne' : 'manyToMany';
      const inverseOf: Record<string, string> = {
        manyToOne: 'oneToMany',
        oneToOne: 'oneToOne',
        manyToMany: 'manyToMany',
      };

      it('rebuilds the counterpart when the relation kind changes', () => {
        const { contentTypes } = (global as any).strapi;
        Object.assign(contentTypes[shelfUid].__schema__.attributes.books, {
          private: true,
          required: true,
        });

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: {
                type: 'relation',
                relation: otherKind,
                target: shelfUid,
                inversedBy: 'books',
              },
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, bookUid).shelf).toMatchObject({ relation: otherKind });
        expect(attributesOf(builder, shelfUid).books).toMatchObject({
          relation: inverseOf[otherKind],
          private: true,
          required: true,
        });
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'books']);
      });

      it('writes only mappedBy when the kind change makes the owner a oneToMany inverse side', () => {
        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: {
                type: 'relation',
                relation: 'oneToMany',
                target: shelfUid,
                inversedBy: 'books',
              },
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, bookUid).shelf).toMatchObject({
          relation: 'oneToMany',
          mappedBy: 'books',
        });
        expect(attributesOf(builder, bookUid).shelf).not.toHaveProperty('inversedBy');
        expect(attributesOf(builder, shelfUid).books).toMatchObject({ relation: 'manyToOne' });
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'books']);
      });

      it('rejects a new inverse side whose owner does not point back to it', () => {
        // Book.shelf is a one-way relation; the save of Shelf adds its other side
        const { contentTypes } = (global as any).strapi;
        contentTypes[bookUid].__schema__.attributes.shelf = {
          type: 'relation',
          relation: kind,
          target: shelfUid,
        };
        delete contentTypes[shelfUid].__schema__.attributes.books;

        expect(() =>
          editAll(
            {
              [shelfUid]: {
                name: { type: 'string' },
                books: {
                  type: 'relation',
                  relation: inverseOf[kind],
                  target: bookUid,
                  mappedBy: 'shelf',
                },
              },
            },
            [shelfUid]
          )
        ).toThrow(
          `Relation books of ${shelfUid} cannot have shelf of ${bookUid} as its other side: shelf is not a ${kind} relation to ${shelfUid} with inversedBy books`
        );
      });

      it('keeps a new inverse side whose owner already points back to it', () => {
        // Book.rack names Shelf.volumes, which the save of Shelf adds
        const { contentTypes } = (global as any).strapi;
        const rack = { type: 'relation', relation: kind, target: shelfUid, inversedBy: 'volumes' };
        contentTypes[bookUid].__schema__.attributes.rack = rack;

        const builder = editAll(
          {
            [shelfUid]: {
              name: { type: 'string' },
              books: relation(inverseOf[kind], bookUid, 'shelf'),
              volumes: {
                type: 'relation',
                relation: inverseOf[kind],
                target: bookUid,
                mappedBy: 'rack',
              },
            },
          },
          [shelfUid]
        );

        expect(attributesOf(builder, bookUid).rack).toEqual(rack);
        expectValidPair(builder, [bookUid, 'rack'], [shelfUid, 'volumes'], 'first');
      });

      it('keeps a new self relation whose two sides point back to each other', () => {
        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: relation(kind, shelfUid, 'books'),
              parent: { type: 'relation', relation: kind, target: bookUid, inversedBy: 'children' },
              children: {
                type: 'relation',
                relation: inverseOf[kind],
                target: bookUid,
                mappedBy: 'parent',
              },
            },
          },
          [bookUid]
        );

        expectValidPair(builder, [bookUid, 'parent'], [bookUid, 'children'], 'first');
      });

      it('rejects a new self relation whose two sides do not have matching kinds', () => {
        expect(() =>
          editAll(
            {
              [bookUid]: {
                title: { type: 'string' },
                shelf: relation(kind, shelfUid, 'books'),
                parent: {
                  type: 'relation',
                  relation: kind,
                  target: bookUid,
                  inversedBy: 'children',
                },
                children: {
                  type: 'relation',
                  relation: otherKind,
                  target: bookUid,
                  mappedBy: 'parent',
                },
              },
            },
            [bookUid]
          )
        ).toThrow(
          `children is not a ${inverseOf[kind]} relation to ${bookUid} with mappedBy parent`
        );
      });

      it('makes a one-way relation the owner when the save gives it inversedBy', () => {
        // Shelf.books (mappedBy: shelf) was added in an earlier save; Book.shelf is one-way
        const { contentTypes } = (global as any).strapi;
        contentTypes[bookUid].__schema__.attributes.shelf = {
          type: 'relation',
          relation: kind,
          target: shelfUid,
        };

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: { type: 'relation', relation: kind, target: shelfUid, inversedBy: 'books' },
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, bookUid).shelf).toMatchObject({ inversedBy: 'books' });
        expect(attributesOf(builder, shelfUid).books).toMatchObject({ mappedBy: 'shelf' });
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'books']);
      });

      it('rejects a new owner whose other side the save removes', () => {
        // Book drops shelf and adds rack, with the other side of shelf
        expect(() =>
          editAll(
            {
              [bookUid]: {
                title: { type: 'string' },
                rack: { type: 'relation', relation: kind, target: shelfUid, inversedBy: 'books' },
              },
            },
            [bookUid]
          )
        ).toThrow(
          `Relation rack of ${bookUid} cannot have books of ${shelfUid} as its other side: ${shelfUid} has no attribute books after the save`
        );
      });

      it('rejects a new owner whose other side points back to another owner', () => {
        expect(() =>
          editAll(
            {
              [bookUid]: {
                title: { type: 'string' },
                shelf: relation(kind, shelfUid, 'books'),
                rack: { type: 'relation', relation: kind, target: shelfUid, inversedBy: 'books' },
              },
            },
            [bookUid]
          )
        ).toThrow(`books is not a ${inverseOf[kind]} relation to ${bookUid} with mappedBy rack`);
      });

      it('keeps the pair when the owner is saved unchanged', () => {
        const { contentTypes } = (global as any).strapi;
        const books = contentTypes[shelfUid].__schema__.attributes.books;

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: { type: 'relation', relation: kind, target: shelfUid, inversedBy: 'books' },
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, shelfUid).books).toMatchObject(books);
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'books']);
      });

      it('keeps the owner when the inverse side is saved unchanged', () => {
        const { contentTypes } = (global as any).strapi;
        const shelf = contentTypes[bookUid].__schema__.attributes.shelf;
        const books = { ...contentTypes[shelfUid].__schema__.attributes.books, visible: false };
        contentTypes[shelfUid].__schema__.attributes.books = books;

        const builder = editAll(
          { [shelfUid]: { name: { type: 'string' }, books, label: { type: 'string' } } },
          [shelfUid]
        );

        expect(attributesOf(builder, bookUid).shelf).toMatchObject(shelf);
        expect(attributesOf(builder, shelfUid).books).toMatchObject({ visible: false });
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'books']);
      });
    });

    describe('with a body in the format of the GET response of the single-type route', () => {
      // That body has the stored inversedBy or mappedBy next to targetAttribute
      it('makes a one-way relation the owner when a save of its type alone gives it another side', () => {
        const { contentTypes } = (global as any).strapi;
        contentTypes[bookUid].__schema__.attributes.shelf = {
          type: 'relation',
          relation: kind,
          target: shelfUid,
        };
        delete contentTypes[shelfUid].__schema__.attributes.books;

        const builder = editAll(
          { [bookUid]: { title: { type: 'string' }, shelf: relation(kind, shelfUid, 'books') } },
          [bookUid]
        );

        expect(attributesOf(builder, bookUid).shelf).toMatchObject({ inversedBy: 'books' });
        expect(attributesOf(builder, shelfUid).books).toMatchObject({ mappedBy: 'shelf' });
      });

      it('renames the counterpart', () => {
        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: { ...relation(kind, shelfUid, 'tomes'), inversedBy: 'books' },
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'tomes']);
      });

      it('makes the owner a one-way relation when the body sets targetAttribute to null', () => {
        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: {
                ...relation(kind, shelfUid, 'books'),
                targetAttribute: null,
                inversedBy: 'books',
              },
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, bookUid).shelf).toMatchObject({
          relation: kind,
          target: shelfUid,
        });
        expect(attributesOf(builder, bookUid).shelf).not.toHaveProperty('inversedBy');
        expect(attributesOf(builder, bookUid).shelf).not.toHaveProperty('mappedBy');
        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
      });

      it('writes only mappedBy when the kind change makes the owner a oneToMany inverse side', () => {
        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: { ...relation('oneToMany', shelfUid, 'books'), inversedBy: 'books' },
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, bookUid).shelf).toMatchObject({
          relation: 'oneToMany',
          mappedBy: 'books',
        });
        expect(attributesOf(builder, bookUid).shelf).not.toHaveProperty('inversedBy');
        expect(attributesOf(builder, shelfUid).books).toMatchObject({ relation: 'manyToOne' });
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'books'], 'second');
      });

      it('writes only inversedBy when the kind change makes the inverse side a manyToOne owner', () => {
        const builder = editAll(
          {
            [shelfUid]: {
              name: { type: 'string' },
              books: { ...relation('manyToOne', bookUid, 'shelf'), mappedBy: 'shelf' },
            },
          },
          [shelfUid]
        );

        expect(attributesOf(builder, shelfUid).books).toMatchObject({
          relation: 'manyToOne',
          inversedBy: 'shelf',
        });
        expect(attributesOf(builder, shelfUid).books).not.toHaveProperty('mappedBy');
        expectValidPair(builder, [shelfUid, 'books'], [bookUid, 'shelf'], 'first');
      });

      it('keeps an inverse side that a non-configurable owner names when the other owner is retargeted', () => {
        // Book.mainShelf, not configurable, and Book.shelf both name Shelf.books; Shelf.books
        // is paired with Book.mainShelf
        const { contentTypes } = (global as any).strapi;
        const mainShelf = {
          type: 'relation',
          relation: kind,
          target: shelfUid,
          inversedBy: 'books',
          configurable: false,
        };
        contentTypes[bookUid].__schema__.attributes.mainShelf = mainShelf;
        contentTypes[shelfUid].__schema__.attributes.books.mappedBy = 'mainShelf';

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              mainShelf: { ...mainShelf, targetAttribute: 'books' },
              shelf: { ...relation(kind, bookcaseUid, 'books'), inversedBy: 'books' },
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, bookUid).mainShelf).toEqual(mainShelf);
        expect(attributesOf(builder, shelfUid).books).toMatchObject({
          target: bookUid,
          mappedBy: 'mainShelf',
        });
        expectValidPair(builder, [bookUid, 'shelf'], [bookcaseUid, 'books']);
      });
    });

    describe('when the counterpart name is taken on the target', () => {
      it('rejects a new relation whose counterpart name is a scalar attribute', () => {
        expect(() =>
          editAll(
            {
              [bookUid]: {
                title: { type: 'string' },
                shelf: relation(kind, shelfUid, 'books'),
                bookcase: relation(kind, bookcaseUid, 'name'),
              },
            },
            [bookUid]
          )
        ).toThrow(
          `Relation bookcase of ${bookUid} cannot have name of ${bookcaseUid} as its other side: the save would replace name, which stores its own data`
        );
      });

      it('rejects a new relation whose counterpart name is a one-way relation', () => {
        const { contentTypes } = (global as any).strapi;
        contentTypes[bookcaseUid].__schema__.attributes.items = {
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
        };

        expect(() =>
          editAll(
            {
              [bookUid]: {
                title: { type: 'string' },
                shelf: relation(kind, shelfUid, 'books'),
                bookcase: relation(kind, bookcaseUid, 'items'),
              },
            },
            [bookUid]
          )
        ).toThrow(
          `Relation bookcase of ${bookUid} cannot have items of ${bookcaseUid} as its other side: the save would replace items, which stores its own data`
        );
      });

      it('rejects a relation whose other side in the stored format is a scalar attribute', () => {
        // The stored format names the other side with inversedBy only
        expect(() =>
          editAll(
            {
              [bookUid]: {
                title: { type: 'string' },
                shelf: { type: 'relation', relation: kind, target: shelfUid, inversedBy: 'name' },
              },
            },
            [bookUid]
          )
        ).toThrow(
          `Relation shelf of ${bookUid} cannot have name of ${shelfUid} as its other side: the save would replace name, which stores its own data`
        );
      });

      it('rejects a new relation whose counterpart name is the other side of another pair', () => {
        // Bookcase.items is the inverse side of Book.bookcase, which the save keeps
        const { contentTypes } = (global as any).strapi;
        contentTypes[bookUid].__schema__.attributes.bookcase = {
          type: 'relation',
          relation: kind,
          target: bookcaseUid,
          inversedBy: 'items',
        };
        contentTypes[bookcaseUid].__schema__.attributes.items = {
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          mappedBy: 'bookcase',
        };

        expect(() =>
          editAll(
            {
              [bookUid]: {
                title: { type: 'string' },
                shelf: relation(kind, shelfUid, 'books'),
                bookcase: relation(kind, bookcaseUid, 'items'),
                stack: relation(kind, bookcaseUid, 'items'),
              },
            },
            [bookUid]
          )
        ).toThrow(
          `Relation stack of ${bookUid} cannot have items of ${bookcaseUid} as its other side`
        );
      });

      it.each(permutations([bookUid, shelfUid]))(
        'rejects a save whose target type makes the counterpart name a scalar attribute (%s, %s)',
        (...order) => {
          // Book keeps Shelf.books as the other side of shelf, Shelf makes books a string
          expect(() =>
            editAll(
              {
                [bookUid]: { title: { type: 'string' }, shelf: relation(kind, shelfUid, 'books') },
                [shelfUid]: { name: { type: 'string' }, books: { type: 'string' } },
              },
              order
            )
          ).toThrow(
            `Relation shelf of ${bookUid} cannot have books of ${shelfUid} as its other side`
          );
        }
      );

      it('keeps the last of two relations of the save that name the same other side', () => {
        // Same result as before the check: the other side points back to the last one written
        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: relation(kind, shelfUid, 'books'),
              first: relation(kind, bookcaseUid, 'items'),
              second: relation(kind, bookcaseUid, 'items'),
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, bookcaseUid).items).toMatchObject({ target: bookUid });
        expect([
          attributesOf(builder, bookcaseUid).items.mappedBy,
          attributesOf(builder, bookcaseUid).items.inversedBy,
        ]).toContain('second');
      });

      it('rejects an other side that does not point back in the state that the save leaves', () => {
        const builder = createBuilder();
        builder.editContentType({
          uid: bookUid,
          kind: 'collectionType',
          displayName: bookUid,
          draftAndPublish: false,
          attributes: { title: { type: 'string' }, shelf: relation(kind, bookcaseUid, 'books') },
        });

        // Bookcase.books no longer points back to Book.shelf
        builder.contentTypes.get(bookcaseUid).setAttribute('books', {
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          mappedBy: 'other',
        });

        expect(() => builder.assertRelationPairs()).toThrow(
          `Relation shelf of ${bookUid} cannot have books of ${bookcaseUid} as its other side: books is not a relation that points back to shelf`
        );
      });

      it('renames the owner of a self relation as the rename:field command sends it', () => {
        // Book.parent owns Book.children. The command sends the formatted schema with parent
        // renamed to mother, and children still names parent
        const selfKind = kind === 'manyToOne' ? 'oneToMany' : oppositeRelation[kind];
        const { contentTypes } = (global as any).strapi;
        Object.assign(contentTypes[bookUid].__schema__.attributes, {
          parent: { type: 'relation', relation: kind, target: bookUid, inversedBy: 'children' },
          children: { type: 'relation', relation: selfKind, target: bookUid, mappedBy: 'parent' },
        });

        const builder = createBuilder();
        builder.editContentType({
          uid: bookUid,
          kind: 'collectionType',
          displayName: bookUid,
          draftAndPublish: false,
          renames: [{ oldName: 'parent', newName: 'mother' }],
          attributes: {
            title: { type: 'string' },
            shelf: relation(kind, shelfUid, 'books'),
            mother: { ...relation(kind, bookUid, 'children'), inversedBy: 'children' },
            children: { ...relation(selfKind, bookUid, 'parent'), mappedBy: 'parent' },
          },
        });
        builder.assertRelationPairs();

        expect(attributesOf(builder, bookUid)).not.toHaveProperty('parent');
        expect(attributesOf(builder, bookUid).mother).toMatchObject({ inversedBy: 'children' });
        expect(attributesOf(builder, bookUid).children).toMatchObject({ mappedBy: 'mother' });
      });

      it('keeps the other side name of a relation to another type when the save renames an attribute with that name', () => {
        // Book renames its string books to tomes; Book.shelf names Shelf.books, on Shelf
        (global as any).strapi.contentTypes[bookUid].__schema__.attributes.books = {
          type: 'string',
        };

        const builder = createBuilder();
        builder.editContentType({
          uid: bookUid,
          kind: 'collectionType',
          displayName: bookUid,
          draftAndPublish: false,
          renames: [{ oldName: 'books', newName: 'tomes' }],
          attributes: {
            title: { type: 'string' },
            shelf: relation(kind, shelfUid, 'books'),
            tomes: { type: 'string' },
          },
        });
        builder.assertRelationPairs();

        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('tomes');
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'books']);
      });

      it.each(permutations([bookUid, shelfUid]))(
        'keeps a one-way relation the owner when the save adds its other side (%s, %s)',
        (...order) => {
          // Book.shelf, one-way, holds the links: it stays the owner in every order
          const { contentTypes } = (global as any).strapi;
          contentTypes[bookUid].__schema__.attributes.shelf = {
            type: 'relation',
            relation: kind,
            target: shelfUid,
          };
          delete contentTypes[shelfUid].__schema__.attributes.books;

          const builder = editAll(
            {
              [bookUid]: { title: { type: 'string' }, shelf: relation(kind, shelfUid, 'books') },
              [shelfUid]: {
                name: { type: 'string' },
                books: relation(oppositeRelation[kind], bookUid, 'shelf'),
              },
            },
            order
          );

          expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'books'], 'first');
        }
      );

      // A oneToMany other side cannot own the pair
      it.skipIf(kind === 'manyToOne')(
        'keeps two new relations that name the same existing owner as owners, as before',
        () => {
          // Shelf.books owns the pair with Book.shelf. A save of Book alone drops shelf and adds
          // first and second, both with the other side books: same result as develop
          const { contentTypes } = (global as any).strapi;
          contentTypes[shelfUid].__schema__.attributes.books = {
            type: 'relation',
            relation: kind,
            target: bookUid,
            inversedBy: 'shelf',
          };
          contentTypes[bookUid].__schema__.attributes.shelf = {
            type: 'relation',
            relation: kind,
            target: shelfUid,
            mappedBy: 'books',
          };

          const builder = editAll(
            {
              [bookUid]: {
                title: { type: 'string' },
                first: relation(kind, shelfUid, 'books'),
                second: relation(kind, shelfUid, 'books'),
              },
            },
            [bookUid]
          );

          expect(attributesOf(builder, bookUid).first).toMatchObject({ inversedBy: 'books' });
          expect(attributesOf(builder, bookUid).second).toMatchObject({ inversedBy: 'books' });
          expect(attributesOf(builder, shelfUid).books).toMatchObject({ mappedBy: 'second' });
        }
      );

      it.skipIf(kind === 'manyToOne')(
        'writes one owner for a self pair that takes the name of a relation to a deleted type',
        () => {
          // Book.alias is a one-way relation to Shelf. The save deletes Shelf, then adds the self
          // pair Book.reference / Book.alias, with reference first
          const { contentTypes } = (global as any).strapi;
          contentTypes[bookUid].__schema__.attributes.alias = {
            type: 'relation',
            relation: kind,
            target: shelfUid,
          };

          const builder = createBuilder();
          builder.deleteContentType(shelfUid);
          builder.editContentType({
            uid: bookUid,
            kind: 'collectionType',
            displayName: bookUid,
            draftAndPublish: false,
            attributes: {
              title: { type: 'string' },
              reference: relation(kind, bookUid, 'alias'),
              alias: relation(kind, bookUid, 'reference'),
            },
          });
          builder.assertRelationPairs();

          expectValidPair(builder, [bookUid, 'reference'], [bookUid, 'alias']);
        }
      );

      it.skipIf(kind === 'manyToOne').each(permutations([bookUid, shelfUid]))(
        'keeps a one-way relation the owner when a scalar of the save becomes its other side (%s, %s)',
        (...order) => {
          // Shelf.books is one-way to Book and holds the links. Book.label, a string, becomes
          // the other side of Shelf.books
          const { contentTypes } = (global as any).strapi;
          contentTypes[shelfUid].__schema__.attributes.books = {
            type: 'relation',
            relation: kind,
            target: bookUid,
          };
          contentTypes[bookUid].__schema__.attributes = {
            title: { type: 'string' },
            label: { type: 'string' },
          };

          const builder = editAll(
            {
              [bookUid]: { title: { type: 'string' }, label: relation(kind, shelfUid, 'books') },
              [shelfUid]: { name: { type: 'string' }, books: relation(kind, bookUid, 'label') },
            },
            order
          );

          expectValidPair(builder, [shelfUid, 'books'], [bookUid, 'label'], 'first');
        }
      );

      it.each([
        ['the deletion first', true],
        ['the edit first', false],
      ])(
        'writes one owner for a self pair that takes the name of the inverse side of a deleted type, with %s',
        (_label, deleteFirst) => {
          // Shelf.books is the inverse side of Book.shelf. The save deletes Book and adds the
          // self pair Shelf.books / Shelf.mates, with books first
          const selfKind = kind === 'manyToOne' ? 'manyToMany' : kind;
          const builder = createBuilder();
          const editShelf = () =>
            builder.editContentType({
              uid: shelfUid,
              kind: 'collectionType',
              displayName: shelfUid,
              draftAndPublish: false,
              attributes: {
                name: { type: 'string' },
                books: relation(selfKind, shelfUid, 'mates'),
                mates: relation(selfKind, shelfUid, 'books'),
              },
            });

          if (deleteFirst) {
            builder.deleteContentType(bookUid);
            editShelf();
          } else {
            editShelf();
            builder.deleteContentType(bookUid);
          }
          builder.assertRelationPairs();

          expectValidPair(builder, [shelfUid, 'books'], [shelfUid, 'mates']);
        }
      );

      it('gives a new relation the name of a one-way relation to a deleted type', () => {
        // Shelf.alias is one-way to Bookcase. The save deletes Bookcase, and Book.rack takes
        // alias as its other side, without sending Shelf
        const { contentTypes } = (global as any).strapi;
        contentTypes[shelfUid].__schema__.attributes.alias = {
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookcaseUid,
        };

        const builder = createBuilder();
        builder.deleteContentType(bookcaseUid);
        builder.editContentType({
          uid: bookUid,
          kind: 'collectionType',
          displayName: bookUid,
          draftAndPublish: false,
          attributes: {
            title: { type: 'string' },
            shelf: relation(kind, shelfUid, 'books'),
            rack: relation(kind, shelfUid, 'alias'),
          },
        });
        builder.assertRelationPairs();

        // Shelf.alias held the links to the deleted type: Book.rack owns the new pair
        expectValidPair(builder, [bookUid, 'rack'], [shelfUid, 'alias'], 'first');
      });

      it.each([
        ['the deletion first', true],
        ['the edit first', false],
      ])(
        'gives a new relation the other side name that a deleted type frees, with %s',
        (_label, deleteFirst) => {
          // Book.shelf owns Shelf.books. The save deletes Book, and Bookcase.rack takes books
          const builder = createBuilder();
          const editBookcase = () =>
            builder.editContentType({
              uid: bookcaseUid,
              kind: 'collectionType',
              displayName: bookcaseUid,
              draftAndPublish: false,
              attributes: { name: { type: 'string' }, rack: relation(kind, shelfUid, 'books') },
            });

          if (deleteFirst) {
            builder.deleteContentType(bookUid);
            editBookcase();
          } else {
            editBookcase();
            builder.deleteContentType(bookUid);
          }
          builder.assertRelationPairs();

          expectValidPair(builder, [bookcaseUid, 'rack'], [shelfUid, 'books']);
        }
      );

      it('accepts a save that deletes the target type of a relation that the save keeps', () => {
        // Same result as before the check: the relation to the deleted type is removed
        const builder = createBuilder();
        builder.editContentType({
          uid: bookUid,
          kind: 'collectionType',
          displayName: bookUid,
          draftAndPublish: false,
          attributes: { title: { type: 'string' }, shelf: relation(kind, shelfUid, 'books') },
        });
        builder.deleteContentType(shelfUid);
        builder.assertRelationPairs();

        expect(attributesOf(builder, bookUid)).not.toHaveProperty('shelf');
      });

      it('rejects a save that removes the other side of a pair that the save keeps', () => {
        // Shelf.books has a stale mappedBy (oldShelf). Renaming Shelf.books to tomes, the
        // admin form sends a new Book.oldShelf for tomes and keeps Book.shelf, which names books
        const { contentTypes } = (global as any).strapi;
        contentTypes[shelfUid].__schema__.attributes.books.mappedBy = 'oldShelf';

        const builder = createBuilder();
        builder.editContentType({
          uid: bookUid,
          kind: 'collectionType',
          displayName: bookUid,
          draftAndPublish: false,
          attributes: {
            title: { type: 'string' },
            shelf: relation(kind, shelfUid, 'books'),
            oldShelf: relation(kind, shelfUid, 'tomes'),
          },
        });
        builder.editContentType({
          uid: shelfUid,
          kind: 'collectionType',
          displayName: shelfUid,
          draftAndPublish: false,
          renames: [{ oldName: 'books', newName: 'tomes' }],
          attributes: {
            name: { type: 'string' },
            tomes: relation(oppositeRelation[kind], bookUid, 'oldShelf'),
          },
        });

        expect(() => builder.assertRelationPairs()).toThrow(
          `Relation shelf of ${bookUid} cannot have books of ${shelfUid} as its other side: the save removes books`
        );
      });

      it('accepts a self relation whose other side takes the name of a renamed attribute', () => {
        // Book renames the string children to kids and adds parent, whose other side is children
        (global as any).strapi.contentTypes[bookUid].__schema__.attributes.children = {
          type: 'string',
        };
        const selfKind = kind === 'manyToOne' ? 'oneToMany' : oppositeRelation[kind];

        const builder = createBuilder();
        builder.editContentType({
          uid: bookUid,
          kind: 'collectionType',
          displayName: bookUid,
          draftAndPublish: false,
          renames: [{ oldName: 'children', newName: 'kids' }],
          attributes: {
            title: { type: 'string' },
            shelf: relation(kind, shelfUid, 'books'),
            kids: { type: 'string' },
            parent: relation(kind, bookUid, 'children'),
            children: relation(selfKind, bookUid, 'parent'),
          },
        });
        builder.assertRelationPairs();

        expect(attributesOf(builder, bookUid).kids).toEqual({ type: 'string' });
        expectValidPair(builder, [bookUid, 'parent'], [bookUid, 'children']);
      });

      it('accepts a counterpart under a name that the target type frees in the same save', () => {
        // Bookcase renames name to label, and Book.bookcase takes name as its other side
        permutations([bookUid, bookcaseUid]).forEach((order) => {
          setStrapi(kind);
          const builder = editAll(
            {
              [bookUid]: {
                title: { type: 'string' },
                shelf: relation(kind, shelfUid, 'books'),
                bookcase: relation(kind, bookcaseUid, 'name'),
              },
              [bookcaseUid]: {
                label: { type: 'string' },
                name: relation(oppositeRelation[kind], bookUid, 'bookcase'),
              },
            },
            order
          );

          expect(attributesOf(builder, bookcaseUid).label).toEqual({ type: 'string' });
          expectValidPair(builder, [bookUid, 'bookcase'], [bookcaseUid, 'name']);
        });
      });

      it('keeps a one-way relation that the owner named before the save', () => {
        // Book.shelf names Shelf.books, which is a one-way relation to Book
        const oneWay = { type: 'relation', relation: oppositeRelation[kind], target: bookUid };
        (global as any).strapi.contentTypes[shelfUid].__schema__.attributes.books = oneWay;

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: relation(kind, shelfUid, 'books'),
              subtitle: { type: 'string' },
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, shelfUid).books).toEqual(oneWay);
        expect(attributesOf(builder, bookUid).shelf).toMatchObject({
          target: shelfUid,
          inversedBy: 'books',
        });
      });
    });

    describe('when the save leaves out the old target type', () => {
      // Saves with only Book, as the AI chat or a direct update-schema call can send
      it('deletes the old owner when the inverse side moves with its new target first', () => {
        // Save of Magazine then Shelf, without Book: same result as with Shelf first
        const builder = editAll(
          {
            [magazineUid]: {
              title: { type: 'string' },
              shelf: relation(kind, shelfUid, 'books'),
            },
            [shelfUid]: {
              name: { type: 'string' },
              books: relation(oppositeRelation[kind], magazineUid, 'shelf'),
            },
          },
          [magazineUid, shelfUid]
        );

        expect(attributesOf(builder, bookUid)).not.toHaveProperty('shelf');
        expectValidPair(builder, [shelfUid, 'books'], [magazineUid, 'shelf']);
      });

      it.each(permutations([bookUid, bookcaseUid]))(
        'removes the inverse side on the old target in a save of Book and Bookcase (%s, %s)',
        (...order) => {
          const builder = editAll(
            {
              [bookUid]: {
                title: { type: 'string' },
                shelf: relation(kind, bookcaseUid, 'books'),
              },
              [bookcaseUid]: {
                name: { type: 'string' },
                books: relation(oppositeRelation[kind], bookUid, 'shelf'),
              },
            },
            order
          );

          expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
          expectValidPair(builder, [bookUid, 'shelf'], [bookcaseUid, 'books']);
        }
      );

      const counterpartOptions = {
        private: true,
        required: true,
        pluginOptions: { i18n: { localized: false } },
        conditions: { visible: { '==': [{ var: 'title' }, 'draft'] } },
      };

      const setShelfBooks = (books: Record<string, unknown>) => {
        (global as any).strapi.contentTypes[shelfUid].__schema__.attributes.books = books;
      };

      it.each([
        ['retargeted', relation(kind, bookcaseUid, 'books')],
        ['deleted', undefined],
      ])('keeps a one-way relation named by inversedBy when the owner is %s', (_, shelf) => {
        // Shelf.books is not the other side of Book.shelf: it stores its own links
        const oneWay = { type: 'relation', relation: oppositeRelation[kind], target: bookUid };
        setShelfBooks(oneWay);

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              ...(shelf === undefined ? {} : { shelf }),
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, shelfUid).books).toEqual(oneWay);
      });

      it('keeps the options of the counterpart that another attribute takes over', () => {
        setShelfBooks({
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          mappedBy: 'shelf',
          ...counterpartOptions,
        });

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: relation(kind, bookcaseUid, 'books'),
              mainShelf: relation(kind, shelfUid, 'books'),
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, shelfUid).books).toMatchObject(counterpartOptions);
        expectValidPair(builder, [bookUid, 'mainShelf'], [shelfUid, 'books']);
        expectValidPair(builder, [bookUid, 'shelf'], [bookcaseUid, 'books']);
      });

      it.each([
        [
          'the relation type changes',
          {
            shelf: relation(kind === 'manyToMany' ? 'manyToOne' : 'manyToMany', shelfUid, 'books'),
          },
          'shelf',
        ],
        [
          'the owner is renamed without a rename hop',
          { holder: relation(kind, shelfUid, 'books') },
          'holder',
        ],
      ])('keeps the options of the counterpart when %s', (_, edited, owner) => {
        setShelfBooks({
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          mappedBy: 'shelf',
          ...counterpartOptions,
        });

        const builder = editAll({ [bookUid]: { title: { type: 'string' }, ...edited } }, [bookUid]);

        expect(attributesOf(builder, shelfUid).books).toMatchObject(counterpartOptions);
        expectValidPair(builder, [bookUid, owner], [shelfUid, 'books']);
      });

      it('keeps the options of the counterpart when the save renames it', () => {
        setShelfBooks({
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          mappedBy: 'shelf',
          ...counterpartOptions,
        });

        const builder = editAll(
          { [bookUid]: { title: { type: 'string' }, shelf: relation(kind, shelfUid, 'tomes') } },
          [bookUid]
        );

        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
        expect(attributesOf(builder, shelfUid).tomes).toMatchObject(counterpartOptions);
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'tomes']);
      });

      it('keeps the options of the owner when a save of the inverse side renames it', () => {
        Object.assign((global as any).strapi.contentTypes[bookUid].__schema__.attributes.shelf, {
          private: true,
          required: true,
        });

        const builder = editAll(
          {
            [shelfUid]: {
              name: { type: 'string' },
              books: relation(oppositeRelation[kind], bookUid, 'holder'),
            },
          },
          [shelfUid]
        );

        expect(attributesOf(builder, bookUid)).not.toHaveProperty('shelf');
        expect(attributesOf(builder, bookUid).holder).toMatchObject({
          private: true,
          required: true,
        });
        expectValidPair(builder, [bookUid, 'holder'], [shelfUid, 'books']);
      });

      it('does not give the options of the old counterpart to the counterpart on a new target', () => {
        setShelfBooks({
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          mappedBy: 'shelf',
          ...counterpartOptions,
        });

        const builder = editAll(
          {
            [bookUid]: { title: { type: 'string' }, shelf: relation(kind, bookcaseUid, 'tomes') },
          },
          [bookUid]
        );

        const tomes = attributesOf(builder, bookcaseUid).tomes;

        expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
        Object.keys(counterpartOptions).forEach((option) => {
          expect(tomes[option]).toBeUndefined();
        });
        expectValidPair(builder, [bookUid, 'shelf'], [bookcaseUid, 'tomes']);
      });

      it('does not take options from an attribute of the new target that has the old counterpart name', () => {
        // Bookcase.books, private, is the inverse side of another pair (Book.bookcase)
        const { contentTypes } = (global as any).strapi;
        contentTypes[bookUid].__schema__.attributes.bookcase = {
          type: 'relation',
          relation: kind,
          target: bookcaseUid,
          inversedBy: 'books',
        };
        contentTypes[bookcaseUid].__schema__.attributes.books = {
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          mappedBy: 'bookcase',
          ...counterpartOptions,
        };

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: relation(kind, bookcaseUid, 'tomes'),
              bookcase: relation(kind, bookcaseUid, 'books'),
            },
          },
          [bookUid]
        );

        const tomes = attributesOf(builder, bookcaseUid).tomes;
        Object.keys(counterpartOptions).forEach((option) => {
          expect(tomes[option]).toBeUndefined();
        });
        expect(attributesOf(builder, bookcaseUid).books).toMatchObject(counterpartOptions);
        expectValidPair(builder, [bookUid, 'shelf'], [bookcaseUid, 'tomes']);
      });

      it('does not take options from a one-way relation that has the old counterpart name', () => {
        const oneWay = {
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          ...counterpartOptions,
        };
        setShelfBooks(oneWay);

        const builder = editAll(
          { [bookUid]: { title: { type: 'string' }, shelf: relation(kind, shelfUid, 'tomes') } },
          [bookUid]
        );

        const tomes = attributesOf(builder, shelfUid).tomes;
        Object.keys(counterpartOptions).forEach((option) => {
          expect(tomes[option]).toBeUndefined();
        });
        expect(attributesOf(builder, shelfUid).books).toEqual(oneWay);
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'tomes']);
      });

      it('keeps the options of the owner that another inverse side takes over', () => {
        // Same save shape on the inverse side: only Shelf, Shelf.stack takes over Book.shelf
        const strapiState = (global as any).strapi;
        Object.assign(strapiState.contentTypes[bookUid].__schema__.attributes.shelf, {
          private: true,
          required: true,
        });

        const builder = editAll(
          {
            [shelfUid]: {
              name: { type: 'string' },
              books: relation(oppositeRelation[kind], magazineUid, 'shelf'),
              stack: relation(oppositeRelation[kind], bookUid, 'shelf'),
            },
          },
          [shelfUid]
        );

        expect(attributesOf(builder, bookUid).shelf).toMatchObject({
          private: true,
          required: true,
        });
        expectValidPair(builder, [bookUid, 'shelf'], [shelfUid, 'stack']);
        expectValidPair(builder, [shelfUid, 'books'], [magazineUid, 'shelf']);
      });

      it('writes two valid pairs when two relations swap their targets', () => {
        const strapiState = (global as any).strapi;
        strapiState.contentTypes[bookUid].__schema__.attributes.bookcase = {
          type: 'relation',
          relation: kind,
          target: bookcaseUid,
          inversedBy: 'items',
        };
        strapiState.contentTypes[bookcaseUid].__schema__.attributes.items = {
          type: 'relation',
          relation: oppositeRelation[kind],
          target: bookUid,
          mappedBy: 'bookcase',
        };

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              shelf: relation(kind, bookcaseUid, 'items'),
              bookcase: relation(kind, shelfUid, 'books'),
            },
          },
          [bookUid]
        );

        expectValidPair(builder, [bookUid, 'shelf'], [bookcaseUid, 'items']);
        expectValidPair(builder, [bookUid, 'bookcase'], [shelfUid, 'books']);
      });
    });

    it('drops the counterpart when the owner is retargeted as a one-way relation', () => {
      const builder = editAll(
        {
          [bookUid]: {
            title: { type: 'string' },
            shelf: { type: 'relation', relation: kind, target: bookcaseUid },
          },
          [shelfUid]: { name: { type: 'string' } },
        },
        [bookUid, shelfUid]
      );

      const shelf = attributesOf(builder, bookUid).shelf;

      expect(attributesOf(builder, shelfUid)).not.toHaveProperty('books');
      expect(attributesOf(builder, bookcaseUid)).not.toHaveProperty('books');
      expect(shelf).toMatchObject({ target: bookcaseUid });
      expect(shelf).not.toHaveProperty('inversedBy');
      expect(shelf).not.toHaveProperty('mappedBy');
    });

    it.each(permutations([bookUid, shelfUid]))(
      'moves a self-referencing relation to another type under its own name (%s, %s)',
      (...order) => {
        // Book.prequel owns Book.sequels; the save retargets Book.prequel to Shelf
        (global as any).strapi.contentTypes[bookUid].__schema__.attributes = {
          title: { type: 'string' },
          prequel: { type: 'relation', relation: kind, target: bookUid, inversedBy: 'sequels' },
          sequels: {
            type: 'relation',
            relation: oppositeRelation[kind],
            target: bookUid,
            mappedBy: 'prequel',
          },
        };

        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              prequel: relation(kind, shelfUid, 'sequels'),
            },
            [shelfUid]: {
              name: { type: 'string' },
              books: relation(oppositeRelation[kind], bookUid, 'shelf'),
              sequels: relation(oppositeRelation[kind], bookUid, 'prequel'),
            },
          },
          order
        );

        expect(attributesOf(builder, bookUid)).not.toHaveProperty('sequels');
        expectValidPair(builder, [bookUid, 'prequel'], [shelfUid, 'sequels']);
      }
    );

    describe('when a save of its type alone retargets one side of a self relation', () => {
      // Book.prequel owns Book.sequels
      beforeEach(() => {
        (global as any).strapi.contentTypes[bookUid].__schema__.attributes = {
          title: { type: 'string' },
          prequel: { type: 'relation', relation: kind, target: bookUid, inversedBy: 'sequels' },
          sequels: {
            type: 'relation',
            relation: oppositeRelation[kind],
            target: bookUid,
            mappedBy: 'prequel',
          },
        };
      });

      it('moves the owner and removes the other side from the type', () => {
        const builder = editAll(
          {
            [bookUid]: { title: { type: 'string' }, prequel: relation(kind, shelfUid, 'sequels') },
          },
          [bookUid]
        );

        expect(attributesOf(builder, bookUid)).not.toHaveProperty('sequels');
        expectValidPair(builder, [bookUid, 'prequel'], [shelfUid, 'sequels'], 'first');
      });

      it('moves the inverse side and removes the other side from the type', () => {
        const builder = editAll(
          {
            [bookUid]: {
              title: { type: 'string' },
              sequels: relation(oppositeRelation[kind], shelfUid, 'prequel'),
            },
          },
          [bookUid]
        );

        expect(attributesOf(builder, bookUid)).not.toHaveProperty('prequel');
        expectValidPair(builder, [bookUid, 'sequels'], [shelfUid, 'prequel'], 'second');
      });

      // The save keeps the other side as it was: its type then has an inverse side whose owner
      // points to Shelf (the next boot fails), or an owner of an inverse side that Shelf owns
      it.each([
        ['owner', 'prequel', relation(kind, shelfUid, 'sequels'), 'sequels'],
        [
          'inverse side',
          'sequels',
          relation(oppositeRelation[kind], shelfUid, 'prequel'),
          'prequel',
        ],
      ])(
        'rejects the save when it moves the %s and keeps the other side',
        (_label, movedKey, moved, keptKey) => {
          const kept = relation(
            keptKey === 'sequels' ? oppositeRelation[kind] : kind,
            bookUid,
            movedKey
          );

          expect(() =>
            editAll(
              { [bookUid]: { title: { type: 'string' }, [movedKey]: moved, [keptKey]: kept } },
              [bookUid]
            )
          ).toThrow(
            `Relation ${keptKey} of ${bookUid} cannot have ${movedKey} of ${bookUid} as its other side`
          );
        }
      );
    });

    it.each([
      ['owner', bookUid, shelfUid, 'books', { title: { type: 'string' } }],
      ['inverse side', shelfUid, bookUid, 'shelf', { name: { type: 'string' } }],
    ])(
      'removes the counterpart when the %s is deleted',
      (_label, editedUid, otherUid, otherKey, attributes) => {
        const builder = editAll({ [editedUid]: attributes }, [editedUid]);

        expect(attributesOf(builder, otherUid)).not.toHaveProperty(otherKey);
      }
    );
  });
});

describe('content-type-builder relations of components', () => {
  const shelfUid = 'api::shelf.shelf';
  const rackUid = 'parts.rack';

  beforeEach(() => {
    (global as any).strapi = {
      dirs: { app: { api: '/app/src/api', components: '/app/src/components' } },
      components: {
        [rackUid]: {
          uid: rackUid,
          category: 'parts',
          modelName: 'rack',
          __filename__: 'rack.json',
          __schema__: {
            collectionName: 'components_parts_racks',
            info: { displayName: 'rack' },
            attributes: { label: { type: 'string' } },
          },
        },
      },
      contentTypes: {
        [shelfUid]: {
          uid: shelfUid,
          apiName: 'shelf',
          modelName: 'shelf',
          info: { singularName: 'shelf', pluralName: 'shelfs', displayName: 'shelf' },
          __schema__: {
            kind: 'collectionType',
            collectionName: 'shelfs',
            info: { singularName: 'shelf', pluralName: 'shelfs', displayName: 'shelf' },
            options: {},
            attributes: { name: { type: 'string' } },
          },
        },
      },
    };
  });

  const editRack = (shelf: Record<string, unknown>) => {
    const builder = createBuilder();
    builder.editComponent({
      uid: rackUid,
      category: 'parts',
      displayName: 'rack',
      attributes: { label: { type: 'string' }, shelf },
    });
    builder.assertRelationPairs();
    return builder;
  };

  it('keeps a one-way relation', () => {
    const shelf = { type: 'relation', relation: 'oneToOne', target: shelfUid };

    expect(editRack(shelf).components.get(rackUid)?.schema.attributes.shelf).toEqual(shelf);
  });

  // The save writes the side that it gets or builds from targetAttribute, never the other side
  it.each([
    ['inversedBy', { inversedBy: 'racks' }],
    ['targetAttribute', { targetAttribute: 'racks' }],
  ])('rejects a relation sent with %s', (_label, side) => {
    expect(() =>
      editRack({ type: 'relation', relation: 'oneToOne', target: shelfUid, ...side })
    ).toThrow(
      `Relation shelf of ${rackUid} cannot have racks of ${shelfUid} as its other side: ${shelfUid} has no attribute racks after the save`
    );
  });
});

describe('content-type-builder editContentType options', () => {
  const articleUid = 'api::article.article';

  beforeEach(() => {
    (global as any).strapi = {
      dirs: { app: { api: '/app/src/api', components: '/app/src/components' } },
      components: {},
      contentTypes: {
        [articleUid]: {
          uid: articleUid,
          apiName: 'article',
          modelName: 'article',
          info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
          __schema__: {
            kind: 'collectionType',
            collectionName: 'articles',
            info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
            options: { draftAndPublish: true, populateCreatorFields: true },
            attributes: { title: { type: 'string' } },
          },
        },
      },
    };
  });

  const edit = (infos: Record<string, unknown>) => {
    const builder = createBuilder();
    builder.editContentType({
      uid: articleUid,
      displayName: 'Article',
      attributes: { title: { type: 'string' } },
      ...infos,
    });
    return builder.contentTypes.get(articleUid).schema.options;
  };

  it('keeps the stored draftAndPublish when the payload does not set it', () => {
    expect(edit({})).toMatchObject({ draftAndPublish: true });
  });

  it('uses draftAndPublish from the payload options when the top-level value is not set', () => {
    expect(edit({ options: { draftAndPublish: false } })).toMatchObject({
      draftAndPublish: false,
    });
  });

  it('uses the top-level draftAndPublish when the payload sets it', () => {
    expect(edit({ draftAndPublish: false, options: { draftAndPublish: true } })).toMatchObject({
      draftAndPublish: false,
    });
  });

  it('keeps the stored option keys when the payload does not send options', () => {
    expect(edit({})).toEqual({ draftAndPublish: true, populateCreatorFields: true });
  });

  it('keeps the stored option keys the payload options do not set', () => {
    expect(edit({ options: { custom: 'value' } })).toEqual({
      draftAndPublish: true,
      populateCreatorFields: true,
      custom: 'value',
    });
  });

  it('uses the payload value for an option key it sets', () => {
    expect(edit({ options: { populateCreatorFields: false } })).toEqual({
      draftAndPublish: true,
      populateCreatorFields: false,
    });
  });

  it('applies stored options, then payload options, then the resolved draftAndPublish', () => {
    expect(
      edit({
        draftAndPublish: false,
        options: { draftAndPublish: true, custom: 'value' },
      })
    ).toEqual({
      draftAndPublish: false,
      populateCreatorFields: true,
      custom: 'value',
    });
  });
});

describe('content-type-builder createContentType draftAndPublish', () => {
  beforeEach(() => {
    (global as any).strapi = {
      dirs: { app: { api: '/app/src/api', components: '/app/src/components' } },
      components: {},
      contentTypes: {},
    };
  });

  const create = (infos: Record<string, unknown>) => {
    const builder = createBuilder();
    const contentType = builder.createContentType({
      kind: 'collectionType',
      singularName: 'article',
      pluralName: 'articles',
      displayName: 'Article',
      attributes: { title: { type: 'string' } },
      ...infos,
    });
    const { options } = contentType.schema;
    if (options === undefined) {
      throw new Error('Expected the created content type to have options');
    }
    return options;
  };

  it('does not set draftAndPublish when the payload does not set it', () => {
    expect(create({}).draftAndPublish).toBeUndefined();
  });

  it('uses draftAndPublish from the payload options when the top-level value is not set', () => {
    expect(create({ options: { draftAndPublish: true } })).toMatchObject({
      draftAndPublish: true,
    });
  });

  it('uses the top-level draftAndPublish when the payload sets it', () => {
    expect(create({ draftAndPublish: false, options: { draftAndPublish: true } })).toMatchObject({
      draftAndPublish: false,
    });
  });
});

describe('content-type-builder editContentType displayName', () => {
  const articleUid = 'api::article.article';

  beforeEach(() => {
    (global as any).strapi = {
      dirs: { app: { api: '/app/src/api', components: '/app/src/components' } },
      components: {},
      contentTypes: {
        [articleUid]: {
          uid: articleUid,
          apiName: 'article',
          modelName: 'article',
          info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
          __schema__: {
            kind: 'collectionType',
            collectionName: 'articles',
            info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
            options: {},
            attributes: { title: { type: 'string' } },
          },
        },
      },
    };
  });

  const edit = (infos: Record<string, unknown>) => {
    const builder = createBuilder();
    builder.editContentType({
      uid: articleUid,
      attributes: { title: { type: 'string' } },
      ...infos,
    });
    return builder.contentTypes.get(articleUid).schema.info;
  };

  it('keeps the stored displayName when the payload omits it', () => {
    expect(edit({})).toMatchObject({ displayName: 'Article' });
  });

  it('keeps the stored displayName when the payload sets it to undefined', () => {
    expect(edit({ displayName: undefined })).toMatchObject({ displayName: 'Article' });
  });

  it('uses the displayName the payload sets', () => {
    expect(edit({ displayName: 'Post' })).toMatchObject({ displayName: 'Post' });
  });
});
