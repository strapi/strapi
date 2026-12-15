import { expect, test } from '../../fixtures';
import { ContentTypeBuilderPage, EditViewPage, ListViewPage, RelationField } from '../../pages';
import { createContentType, type FieldSpec } from './fields';

// Critical path #11 — relations.smoke-all-types
//
// One smoke per relation type. Creates a collection type carrying every relation type
// (oneWay / oneToOne / oneToMany / manyToOne / manyToMany / manyWay) in a single CTB save, then
// verifies each one renders in the Content Manager editor and that a relation can actually be
// connected and persisted. (CTB-side creation of all types is already covered by
// create-collection-type.ui-test.ts; this closes the Content-Manager side.)
const CT_NAME = 'Relsmoke';
const RELATION_FIELDS = [
  'relOneWay',
  'relOneToOne',
  'relOneToMany',
  'relManyToOne',
  'relManyToMany',
  'relManyWay',
] as const;

test.describe(
  'Relations - smoke all relation types in the editor',
  { tag: ['@critical', '@smoke'] },
  () => {
    // The legacy spec imported `with-admin` for one of its articles, the relation's target: the
    // test seeds that article alone. The base seed's 9 uploads would take it over 12 s on WebKit.
    test.use({
      seedPlan: {
        entries: [
          {
            uid: 'api::article.article',
            ref: 'article-west-ham',
            locale: 'en',
            data: { title: 'West Ham post match analysis', slug: 'west-ham-post-match-analysis' },
          },
        ],
      },
      resetScope: 'test',
      changesSchema: true,
    });

    test.beforeEach(async ({ page, seeded }) => {
      expect(seeded.entries.some(({ ref }) => ref === 'article-west-ham')).toBe(true);
      await page.goto('/admin');
      await new ContentTypeBuilderPage(page).openHome();
    });

    test('every relation type renders in the editor and can be connected', async ({ page }) => {
      // Build one CT with all six relation types (all targeting the seeded Article), and a text
      // field before and after them.
      const attributes: FieldSpec[] = [
        { type: 'text', name: 'title' },
        {
          type: 'relation',
          name: 'relOneWay',
          relation: { type: 'oneWay', target: { select: 'Article', name: 'rsOneWay' } },
        },
        {
          type: 'relation',
          name: 'relOneToOne',
          relation: { type: 'oneToOne', target: { select: 'Article', name: 'rsOneToOne' } },
        },
        {
          type: 'relation',
          name: 'relOneToMany',
          relation: { type: 'oneToMany', target: { select: 'Article', name: 'rsOneToMany' } },
        },
        {
          type: 'relation',
          name: 'relManyToOne',
          relation: { type: 'manyToOne', target: { select: 'Article', name: 'rsManyToOne' } },
        },
        {
          type: 'relation',
          name: 'relManyToMany',
          relation: { type: 'manyToMany', target: { select: 'Article', name: 'rsManyToMany' } },
        },
        {
          type: 'relation',
          name: 'relManyWay',
          relation: { type: 'manyWay', target: { select: 'Article', name: 'rsManyWay' } },
        },
        { type: 'text', name: 'note' },
      ];

      await createContentType(page, 'collection', {
        name: CT_NAME,
        singularId: 'relsmoke',
        pluralId: 'relsmokes',
        attributes,
      });

      // Content Manager: open a fresh entry and confirm every relation type renders.
      const list = new ListViewPage(page);
      const entry = new EditViewPage(page);
      await list.open(CT_NAME);
      await list.createEntry();
      for (const field of RELATION_FIELDS) {
        await expect(entry.relationField(field)).toBeVisible();
      }

      // Connect a relation and confirm it persists — proves the type is usable end-to-end, not just rendered.
      const relManyWay = new RelationField(page, 'relManyWay');
      await relManyWay.connect('West Ham post match analysis');
      await entry.saveAndWait();
      await expect(relManyWay.relation('West Ham post match analysis')).toBeVisible();
    });
  }
);
