/**
 * A shared component is copied to a locale that gets its first row. When it links to its own
 * entry, the target is that new row.
 */
import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldComponent,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

const PAGE_UID: UID.ContentType = 'api::page.page';
const NOTE_UID: UID.ContentType = 'api::note.note';

interface Entry {
  id: Data.ID;
  documentId: Data.DocumentID;
  locale: string;
  title: string;
}

interface Link {
  label: string | null;
  page: Entry | null;
  pages: Entry[];
}

interface LinkedEntry extends Entry {
  shared: Link | null;
  sections: Array<{ links: Link[] }>;
  zone: Array<Link & { __component: string }>;
}

type Status = 'draft' | 'published';

const localized = { i18n: { localized: true } };
const notLocalized = { i18n: { localized: false } };

const linkPopulate = { populate: ['page', 'pages'] };

const populate = {
  shared: linkPopulate,
  sections: { populate: { links: linkPopulate } },
  zone: { on: { 'default.page-link': linkPopulate } },
};

let ctx: TestApp;
let rq: Client;

describe('i18n - Self-relation in a non-localized component copied to a new locale', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'i18n-non-localized-self-relations-new-locale',
      scaffold(app) {
        scaffoldComponent(app, {
          uid: 'default.page-link',
          displayName: 'page-link',
          attributes: {
            label: { type: 'string' },
            page: { type: 'relation', relation: 'oneToOne', target: PAGE_UID },
            pages: { type: 'relation', relation: 'oneToMany', target: PAGE_UID },
          },
        });
        // Not declared by the zone: an entry can still hold it after it is removed from the zone
        scaffoldComponent(app, {
          uid: 'default.old-block',
          displayName: 'old-block',
          attributes: { label: { type: 'string' } },
        });
        scaffoldComponent(app, {
          uid: 'default.section',
          displayName: 'section',
          attributes: {
            links: { type: 'component', repeatable: true, component: 'default.page-link' },
          },
        });
        scaffoldComponent(app, {
          uid: 'default.note-link',
          displayName: 'note-link',
          attributes: {
            note: { type: 'relation', relation: 'oneToOne', target: NOTE_UID },
          },
        });
        scaffoldContentType(app, {
          displayName: 'page',
          singularName: 'page',
          pluralName: 'pages',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', pluginOptions: localized },
            shared: {
              type: 'component',
              repeatable: false,
              component: 'default.page-link',
              pluginOptions: notLocalized,
            },
            sections: {
              type: 'component',
              repeatable: true,
              component: 'default.section',
              pluginOptions: notLocalized,
            },
            zone: {
              type: 'dynamiczone',
              components: ['default.page-link'],
              pluginOptions: notLocalized,
            },
          },
        });
        scaffoldContentType(app, {
          displayName: 'note',
          singularName: 'note',
          pluralName: 'notes',
          draftAndPublish: false,
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', pluginOptions: localized },
            shared: {
              type: 'component',
              repeatable: false,
              component: 'default.note-link',
              pluginOptions: notLocalized,
            },
          },
        });
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        locales: [{ name: 'French', code: 'fr' }],
      },
    });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  const create = (title: string) =>
    documents<Entry>(ctx.server, PAGE_UID, 'create', { locale: 'en', data: { title } });

  const update = (documentId: Data.DocumentID, locale: string, data: Record<string, unknown>) =>
    documents(ctx.server, PAGE_UID, 'update', { documentId, locale, data });

  // An en page whose shared components all link to itself, some of them next to another page
  const createLinkedPage = async (otherLocales: string[]) => {
    const other = await create('other');
    for (const locale of otherLocales.filter((locale) => locale !== 'en')) {
      await update(other.documentId, locale, { title: `other ${locale}` });
    }
    await documents(ctx.server, PAGE_UID, 'publish', {
      documentId: other.documentId,
      locale: '*',
    });

    const { documentId } = await create('en');
    await update(documentId, 'en', {
      title: 'en',
      shared: { label: 'single', page: documentId, pages: [documentId, other.documentId] },
      sections: [
        { links: [{ label: 'first', page: other.documentId }] },
        { links: [{ label: 'second' }, { label: 'third', page: documentId }] },
      ],
      zone: [
        { __component: 'default.page-link', label: 'zone', page: other.documentId },
        { __component: 'default.page-link', pages: [other.documentId, documentId] },
      ],
    });

    return { documentId, otherId: other.documentId };
  };

  const read = (documentId: Data.DocumentID, locale: string, status: Status) =>
    documents<LinkedEntry | null>(ctx.server, PAGE_UID, 'findOne', {
      documentId,
      locale,
      status,
      populate,
    });

  // The document and locale each link targets, in order. `self` is the very row holding the link.
  const describeLinks = (entry: LinkedEntry | null, otherId: Data.DocumentID) => {
    if (!entry) {
      return null;
    }

    const target = (page: Entry | null) => {
      if (!page) {
        return null;
      }

      if (page.id === entry.id) {
        return 'self';
      }

      return `${page.documentId === otherId ? 'other' : page.documentId} ${page.locale}`;
    };
    const link = ({ label, page, pages }: Link) => ({
      label,
      page: target(page),
      pages: pages.map(target),
    });

    return {
      shared: entry.shared && link(entry.shared),
      sections: entry.sections.map(({ links }) => links.map(link)),
      zone: entry.zone.map(link),
    };
  };

  const expectedLinks = (locale: string) => ({
    shared: { label: 'single', page: 'self', pages: ['self', `other ${locale}`] },
    sections: [
      [{ label: 'first', page: `other ${locale}`, pages: [] }],
      [
        { label: 'second', page: null, pages: [] },
        { label: 'third', page: 'self', pages: [] },
      ],
    ],
    zone: [
      { label: 'zone', page: `other ${locale}`, pages: [] },
      { label: null, page: null, pages: [`other ${locale}`, 'self'] },
    ],
  });

  const expectLinks = async (
    { documentId, otherId }: { documentId: Data.DocumentID; otherId: Data.DocumentID },
    status: Status
  ) => {
    for (const locale of ['en', 'fr']) {
      const entry = await read(documentId, locale, status);

      expect(describeLinks(entry, otherId)).toEqual(expectedLinks(locale));
    }
  };

  test('Creating a locale in the Content Manager links it to its own row', async () => {
    const page = await createLinkedPage(['en', 'fr']);

    // The admin leaves the shared fields out, so the server copies them
    const res = await rq.put(`/content-manager/collection-types/${PAGE_UID}/${page.documentId}`, {
      query: { locale: 'fr' },
      body: { title: 'fr' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data.shared.page).toEqual({ count: 1 });
    await expectLinks(page, 'draft');
  });

  test('The first publish of the new locale keeps the links of both locales', async () => {
    const page = await createLinkedPage(['en', 'fr']);
    await documents(ctx.server, PAGE_UID, 'publish', {
      documentId: page.documentId,
      locale: 'en',
    });
    await update(page.documentId, 'fr', { title: 'fr' });

    const { entries } = await documents<{ entries: LinkedEntry[] }>(
      ctx.server,
      PAGE_UID,
      'publish',
      { documentId: page.documentId, locale: 'fr', populate }
    );

    expect(describeLinks(entries[0], page.otherId)).toEqual(expectedLinks('fr'));
    await expectLinks(page, 'published');
    await expectLinks(page, 'draft');
  });

  test('Creating and publishing a locale in one update keeps the links of both locales', async () => {
    const page = await createLinkedPage(['en', 'fr']);
    await documents(ctx.server, PAGE_UID, 'publish', {
      documentId: page.documentId,
      locale: 'en',
    });

    const result = await documents<LinkedEntry>(ctx.server, PAGE_UID, 'update', {
      documentId: page.documentId,
      locale: 'fr',
      status: 'published',
      data: { title: 'fr' },
      populate,
    });

    expect(describeLinks(result, page.otherId)).toEqual(expectedLinks('fr'));
    await expectLinks(page, 'published');
    await expectLinks(page, 'draft');
  });

  test('Creating a locale still fails when another linked entry has no such locale', async () => {
    const { documentId, otherId } = await createLinkedPage(['en']);

    const res = await rq.put(`/content-manager/collection-types/${PAGE_UID}/${documentId}`, {
      query: { locale: 'fr' },
      body: { title: 'fr' },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe(`Document with id "${otherId}", locale "fr" not found`);
    expect(await read(documentId, 'fr', 'draft')).toBeNull();
    expect(describeLinks(await read(documentId, 'en', 'draft'), otherId)).toEqual(
      expectedLinks('en')
    );
  });

  test('A component type removed from the zone does not move the link to another component', async () => {
    const { documentId } = await create('en');
    await update(documentId, 'en', {
      zone: [
        { __component: 'default.old-block', label: 'old' },
        { __component: 'default.page-link', label: 'linked', page: documentId },
        { __component: 'default.page-link', label: 'empty' },
      ],
    });

    await update(documentId, 'fr', { title: 'fr' });

    for (const locale of ['en', 'fr']) {
      const entry = await read(documentId, locale, 'draft');

      expect(entry?.zone.map(({ label, page }) => [label, page?.id])).toEqual([
        ['linked', entry?.id],
        ['empty', undefined],
      ]);
    }
  });

  test('Creating a locale links it to its own row without Draft & Publish', async () => {
    const note = await documents<Entry>(ctx.server, NOTE_UID, 'create', {
      locale: 'en',
      data: { title: 'en' },
    });
    const { documentId } = note;
    await documents(ctx.server, NOTE_UID, 'update', {
      documentId,
      locale: 'en',
      data: { shared: { note: documentId } },
    });

    await documents(ctx.server, NOTE_UID, 'update', {
      documentId,
      locale: 'fr',
      data: { title: 'fr' },
    });

    for (const locale of ['en', 'fr']) {
      const entry = await documents<Entry & { shared: { note: Entry | null } }>(
        ctx.server,
        NOTE_UID,
        'findOne',
        { documentId, locale, populate: { shared: { populate: ['note'] } } }
      );

      expect(entry.shared.note?.id).toBe(entry.id);
    }
  });
});
