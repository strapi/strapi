import { sumDraftCounts, sumManyDraftCounts } from '../draft';
import { isBidirectionalManyToMany } from '../draft-relations';

describe('draft-relations utils', () => {
  describe('isBidirectionalManyToMany', () => {
    it('returns true for bidirectional manyToMany', () => {
      expect(
        isBidirectionalManyToMany({
          type: 'relation',
          relation: 'manyToMany',
          target: 'api::tag.tag',
          inversedBy: 'articles',
        })
      ).toBe(true);
    });

    it('returns false for unidirectional manyToMany', () => {
      expect(
        isBidirectionalManyToMany({
          type: 'relation',
          relation: 'manyToMany',
          target: 'api::tag.tag',
        })
      ).toBe(false);
    });
  });

  describe('sumDraftCounts', () => {
    const findMany = jest.fn();
    const strapiMock = {
      getModel: jest.fn((uid: string) => {
        if (uid === 'api::article.article') {
          return {
            uid,
            pluginOptions: { i18n: { localized: true } },
            attributes: {
              category: {
                type: 'relation',
                relation: 'manyToOne',
                target: 'api::tag.tag',
              },
              tags: {
                type: 'relation',
                relation: 'manyToMany',
                target: 'api::tag.tag',
                inversedBy: 'articles',
              },
              authors: {
                type: 'relation',
                relation: 'manyToMany',
                target: 'api::author.author',
                inversedBy: 'articles',
              },
            },
          };
        }

        if (uid === 'api::author.author') {
          return {
            uid,
            attributes: {
              name: { type: 'string' },
            },
            options: { draftAndPublish: true },
          };
        }

        return {
          uid,
          pluginOptions: { i18n: { localized: true } },
          attributes: {
            name: { type: 'string' },
          },
          options: { draftAndPublish: true },
        };
      }),
      db: {
        query: jest.fn(() => ({
          findMany,
        })),
      },
      localization: {
        isLocalizedContentType: jest.fn(
          (model: { pluginOptions?: { i18n?: { localized?: boolean } } }) =>
            model.pluginOptions?.i18n?.localized === true
        ),
      },
    } as any;

    beforeEach(() => {
      findMany.mockReset();
    });

    it('splits bidirectional M2M counts from xToOne counts', async () => {
      findMany.mockResolvedValue([]);

      const counts = await sumDraftCounts(
        strapiMock,
        {
          category: { documentId: 'draft-category', locale: 'en' },
          tags: [
            { documentId: 'draft-tag', locale: 'en' },
            { documentId: 'another-draft-tag', locale: 'en' },
          ],
        },
        'api::article.article'
      );

      expect(counts).toEqual({
        unpublishedRelations: 1,
        draftM2mLinks: 2,
      });
    });

    it('counts xToOne links to documents that already have a published version as published', async () => {
      findMany.mockResolvedValue([{ documentId: 'published-category', locale: 'en' }]);

      const counts = await sumDraftCounts(
        strapiMock,
        {
          category: { documentId: 'published-category', locale: 'en' },
        },
        'api::article.article'
      );

      expect(counts).toEqual({
        unpublishedRelations: 0,
        draftM2mLinks: 0,
      });
    });

    it('counts joinColumn populate shapes that omit a count property', async () => {
      findMany.mockResolvedValue([]);

      const counts = await sumDraftCounts(
        strapiMock,
        {
          category: { id: 1, documentId: 'draft-category', publishedAt: null },
        },
        'api::article.article'
      );

      expect(counts).toEqual({
        unpublishedRelations: 1,
        draftM2mLinks: 0,
      });
    });

    it('ignores bidirectional M2M links to documents that already have a published version', async () => {
      findMany.mockResolvedValue([
        { documentId: 'published-tag', locale: 'en' },
        { documentId: 'another-published-tag', locale: 'en' },
      ]);

      const counts = await sumDraftCounts(
        strapiMock,
        {
          tags: [
            { documentId: 'published-tag', locale: 'en' },
            { documentId: 'another-published-tag', locale: 'en' },
            { documentId: 'draft-only-tag', locale: 'en' },
          ],
        },
        'api::article.article'
      );

      expect(counts).toEqual({
        unpublishedRelations: 0,
        draftM2mLinks: 1,
      });
    });

    it('scopes published-version checks by locale for bidirectional M2M links', async () => {
      findMany.mockResolvedValue([{ documentId: 'tag-fr', locale: 'fr' }]);

      const counts = await sumDraftCounts(
        strapiMock,
        {
          tags: [
            { documentId: 'tag-fr', locale: 'fr' },
            { documentId: 'tag-fr', locale: 'en' },
          ],
        },
        'api::article.article'
      );

      expect(counts).toEqual({
        unpublishedRelations: 0,
        draftM2mLinks: 1,
      });
    });

    it('ignores locale when the M2M target content type is not localized', async () => {
      findMany.mockResolvedValue([{ documentId: 'published-author', locale: null }]);

      const counts = await sumDraftCounts(
        strapiMock,
        {
          authors: [{ documentId: 'published-author', locale: 'en' }],
        },
        'api::article.article'
      );

      expect(counts).toEqual({
        unpublishedRelations: 0,
        draftM2mLinks: 0,
      });
      expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ select: ['documentId'] }));
    });

    it('selects locale only when the M2M target content type is localized', async () => {
      findMany.mockResolvedValue([]);

      await sumDraftCounts(
        strapiMock,
        { tags: [{ documentId: 'draft-tag', locale: 'en' }] },
        'api::article.article'
      );

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ select: ['documentId', 'locale'] })
      );
    });

    it('sumManyDraftCounts returns the sum of the per-entity counts with one query per target', async () => {
      // Published versions in the database, by target content type
      const publishedRows: Record<string, Array<{ documentId: string; locale?: string }>> = {
        'api::tag.tag': [{ documentId: 'published-tag', locale: 'en' }],
        'api::author.author': [{ documentId: 'published-author' }],
      };
      const query = jest.fn((uid: string) => ({
        findMany: jest.fn(async ({ where }: any) =>
          publishedRows[uid].filter((row) => where.documentId.$in.includes(row.documentId))
        ),
      }));
      const strapi = { ...strapiMock, db: { query } };

      const entities = [
        {
          locale: 'en',
          category: { documentId: 'draft-tag', locale: 'en' },
          tags: [
            { documentId: 'published-tag', locale: 'en' },
            { documentId: 'draft-tag', locale: 'en' },
          ],
          authors: [{ documentId: 'draft-author' }, { documentId: 'published-author' }],
        },
        {
          // Links without a locale use the locale of the entry
          locale: 'fr',
          category: { documentId: 'published-tag' },
          tags: [{ documentId: 'draft-tag' }],
          authors: [{ documentId: 'draft-author' }],
        },
        { locale: 'en' },
        { locale: 'en', tags: [{ documentId: 'published-tag', locale: 'en' }] },
      ];

      const perEntity = await Promise.all(
        entities.map((entity) => sumDraftCounts(strapi, entity, 'api::article.article'))
      );
      const expected = perEntity.reduce(
        (total, counts) => total + counts.unpublishedRelations + counts.draftM2mLinks,
        0
      );
      query.mockClear();

      const total = await sumManyDraftCounts(strapi, entities, 'api::article.article');

      // en: category draft-tag, tag draft-tag, author draft-author
      // fr: category published-tag (published only in en), tag draft-tag, author draft-author
      expect(total).toBe(6);
      expect(total).toBe(expected);
      expect(query.mock.calls.map(([uid]) => uid).sort()).toEqual([
        'api::author.author',
        'api::tag.tag',
      ]);
    });

    it('sumManyDraftCounts returns 0 without a query when there are no entities', async () => {
      await expect(sumManyDraftCounts(strapiMock, [], 'api::article.article')).resolves.toBe(0);
      expect(findMany).not.toHaveBeenCalled();
    });
  });
});
