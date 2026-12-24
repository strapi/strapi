import { describe, expect, it, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { createEntryMatcher } from '../match-entries';

const NOTE = 'api::note.note';
const OWN = { owner: { documentId: { $eq: 'u1' } } };

/** A strapi whose Document Service answers from `stored`, by status */
const setup = (options: { draftAndPublish: boolean; stored: Record<string, unknown[]> }) => {
  const findMany = vi.fn(
    async (params: { status?: string }) => options.stored[params.status ?? ''] ?? []
  );
  const strapi = {
    getModel: () => ({ uid: NOTE, options: { draftAndPublish: options.draftAndPublish } }),
    documents: () => ({ findMany }),
  } as unknown as Core.Strapi;

  return { matcher: createEntryMatcher(strapi), findMany };
};

describe('The entry matcher of the Content API', () => {
  describe('by row', () => {
    it('is one query per status of a draft & publish type, for every locale', async () => {
      const { matcher, findMany } = setup({
        draftAndPublish: true,
        stored: { draft: [{ id: 1, documentId: 'a' }], published: [{ id: 2, documentId: 'a' }] },
      });

      const found = await matcher({
        uid: NOTE,
        rows: [
          { id: 1, documentId: 'a' },
          { id: 2, documentId: 'a' },
        ],
        filter: OWN,
      });

      expect([...found].sort()).toEqual(['1', '2']);
      expect(findMany).toHaveBeenCalledTimes(2);
      expect(findMany.mock.calls[0][0]).toMatchObject({
        filters: { $and: [{ id: { $in: [1, 2] } }, OWN] },
        locale: '*',
        status: 'draft',
      });
    });

    it('is one query for a type without draft & publish', async () => {
      const { matcher, findMany } = setup({
        draftAndPublish: false,
        stored: { '': [{ id: 1, documentId: 'a' }] },
      });

      expect([...(await matcher({ uid: NOTE, rows: [{ id: 1 }], filter: OWN }))]).toEqual(['1']);
      expect(findMany).toHaveBeenCalledTimes(1);
    });

    it('matches a row that is stored under the document the entry names', async () => {
      const { matcher } = setup({
        draftAndPublish: false,
        stored: { '': [{ id: 1, documentId: 'a' }] },
      });

      expect([
        ...(await matcher({ uid: NOTE, rows: [{ id: 1, documentId: 'a' }], filter: OWN })),
      ]).toEqual(['1']);
    });

    it('does not match a row that is stored under another document', async () => {
      const { matcher } = setup({
        draftAndPublish: false,
        stored: { '': [{ id: 1, documentId: 'a' }] },
      });

      expect([
        ...(await matcher({ uid: NOTE, rows: [{ id: 1, documentId: 'b' }], filter: OWN })),
      ]).toEqual([]);
    });

    it('takes ids given as strings of digits', async () => {
      const { matcher, findMany } = setup({
        draftAndPublish: false,
        stored: { '': [{ id: 7, documentId: 'a' }] },
      });

      expect([...(await matcher({ uid: NOTE, rows: [{ id: '7' }], filter: OWN }))]).toEqual(['7']);
      expect(findMany.mock.calls[0][0].filters).toEqual({ $and: [{ id: { $in: ['7'] } }, OWN] });
    });
  });

  describe('by document', () => {
    it('answers with the document ids of the entries that match', async () => {
      const { matcher, findMany } = setup({
        draftAndPublish: true,
        stored: { draft: [{ documentId: 'a' }] },
      });

      const found = await matcher({
        uid: NOTE,
        documentIds: ['a', 'b'],
        filter: OWN,
        status: 'draft',
        locale: 'fr',
      });

      expect([...found]).toEqual(['a']);
      expect(findMany.mock.calls[0][0]).toMatchObject({ status: 'draft', locale: 'fr' });
    });
  });
});
