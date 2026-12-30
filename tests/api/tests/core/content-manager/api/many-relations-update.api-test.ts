/**
 * API tests for GitHub issue #25198:
 * Create and publish entries with many relations (100 and 550).
 * Ensures create + publish succeed on all databases. On SQLite, batching keeps
 * join-table inserts ≤500 rows to avoid "too many terms in compound SELECT".
 *
 * Member setup uses db.createMany (not N sequential CM HTTP creates) so MySQL CI
 * stays under the per-test budget — the assertions still exercise CM update /
 * publish / attachRelations at 550 links.
 *
 * `strapi.db.query()` runs in the server: `queryDb` for createMany / findMany, and a server
 * script (server/many-relations-update.js) for the repository's attachRelations.
 *
 * @see https://github.com/strapi/strapi/issues/25198
 */
import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;
const data: {
  members: Array<{ documentId: Data.DocumentID; name: string }>;
  owners: unknown[];
} = {
  members: [],
  owners: [],
};

const UID_OWNER: UID.ContentType = 'api::owner.owner';
const UID_MEMBER: UID.ContentType = 'api::member.member';

const expectRelationCount = (value: unknown[] | { count: number }, expected: number) => {
  // Content Manager can return toMany relations either as:
  // - an array (fully populated) or
  // - an object like { count: number } (count-only populate)
  if (Array.isArray(value)) {
    expect(value).toHaveLength(expected);
    return;
  }

  expect(value).toBeDefined();
  expect(value.count).toBe(expected);
};

// Member has the inverse side 'owners' of the Owner's members relation: the old builder added it
// from the Owner's targetAttribute.
const memberModel = {
  displayName: 'Member',
  singularName: 'member',
  pluralName: 'members',
  description: '',
  attributes: {
    name: { type: 'string' },
    owners: {
      type: 'relation',
      relation: 'manyToMany',
      target: UID_OWNER,
      mappedBy: 'members',
    },
  },
};

const ownerModel = {
  displayName: 'Owner',
  singularName: 'owner',
  pluralName: 'owners',
  description: '',
  draftAndPublish: true,
  attributes: {
    name: { type: 'string' },
    members: {
      type: 'relation',
      relation: 'manyToMany',
      target: UID_MEMBER,
      inversedBy: 'owners',
    },
  },
};

const createOwnerWithMembers = async (name: string, memberDocumentIds: Data.DocumentID[]) => {
  return rq({
    method: 'POST',
    url: `/content-manager/collection-types/${UID_OWNER}`,
    body: {
      name,
      members: { set: memberDocumentIds.map((documentId) => ({ documentId })) },
    },
  });
};

/**
 * Bulk-create members for relation payload setup.
 * Avoids hundreds of sequential CM HTTP round-trips (primary cause of MySQL
 * 120s timeouts on this suite).
 */
const createMembers = async (count: number, namePrefix = 'member') => {
  const rows: Array<{ documentId: Data.DocumentID; name: string }> = Array.from(
    { length: count },
    (_, i) => ({
      documentId: `${namePrefix}-${i}`,
      name: `${namePrefix}-${i}`,
    })
  );

  const res = await queryDb<{ count: number; ids: Data.ID[] }>(
    ctx.server,
    UID_MEMBER,
    'createMany',
    { data: rows }
  );
  expect(res.count).toBe(count);
  expect(res.ids).toHaveLength(count);

  data.members.push(...rows);
  return rows.map((row) => row.documentId);
};

describe('CM API - Many relations update (GH#25198)', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-many-relations-update',
      scaffold(app) {
        scaffoldContentType(app, memberModel);
        scaffoldContentType(app, ownerModel);
        scaffoldServerScript(app, path.join(__dirname, 'server/many-relations-update.js'));
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  /**
   * Same flow for each relation count: create N members, create owner with those members, publish.
   * Both must succeed on all databases (GH#25198: on SQLite, batching keeps each batch ≤500).
   */
  // Rows are arrays, not `{ relationCount, label }` objects: Vitest quotes the strings it puts
  // in a `$label` title ('100 relations'), Jest did not.
  test.each([
    [100, '100 relations'],
    [550, '550 relations'],
  ])(
    'Publish entry with %i relations (%s)',
    async (relationCount) => {
      const memberDocumentIds = await createMembers(relationCount, `member-${relationCount}`);

      const createRes = await createOwnerWithMembers(
        `Owner with ${relationCount} members`,
        memberDocumentIds
      );
      expect(createRes.statusCode).toBe(201);
      expect(createRes.body.data).toBeDefined();
      expect(createRes.body.data.documentId).toBeDefined();
      data.owners.push(createRes.body.data);

      const publishRes = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${UID_OWNER}/${createRes.body.data.documentId}/actions/publish`,
      });
      expect(publishRes.statusCode).toBe(200);
      expect(publishRes.body.data).toBeDefined();
      expect(publishRes.body.data.publishedAt).toBeDefined();
    },
    120000
  );

  /**
   * Update (PUT) an entry with 550 relations exercises updateRelations + dialect join-table insert.
   * On SQLite, batching keeps each batch ≤500 (GH#25198).
   */
  test('Update entry with 550 relations', async () => {
    const relationCount = 550;
    const memberDocumentIds = await createMembers(relationCount, 'member-update');

    const createRes = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_OWNER}`,
      body: { name: 'Owner to update' },
    });
    expect(createRes.statusCode).toBe(201);
    const documentId = createRes.body.data.documentId;

    const updateRes = await rq({
      method: 'PUT',
      url: `/content-manager/collection-types/${UID_OWNER}/${documentId}`,
      body: {
        members: { set: memberDocumentIds.map((id) => ({ documentId: id })) },
      },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.body.data).toBeDefined();
    expect(updateRes.body.data.members).toBeDefined();
    expectRelationCount(updateRes.body.data.members, relationCount);
  }, 120000);

  /**
   * repository.attachRelations(id, data) with 550 relations exercises the transaction-wrapped
   * path and batched join-table insert (GH#25198).
   */
  test('Repository.attachRelations with 550 relations succeeds', async () => {
    const relationCount = 550;
    const memberDocumentIds = await createMembers(relationCount, 'member-repo');

    const memberEntities = await queryDb<Array<{ id: Data.ID }>>(
      ctx.server,
      UID_MEMBER,
      'findMany',
      {
        where: { documentId: { $in: memberDocumentIds } },
      }
    );
    const memberIds = memberEntities.map((m) => m.id);
    expect(memberIds).toHaveLength(relationCount);

    const createRes = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${UID_OWNER}`,
      body: { name: 'Owner for repo attach' },
    });
    expect(createRes.statusCode).toBe(201);
    const ownerDocumentId = createRes.body.data.documentId;

    const ownerEntities = await queryDb<Array<{ id: Data.ID }>>(ctx.server, UID_OWNER, 'findMany', {
      where: { documentId: ownerDocumentId },
    });
    expect(ownerEntities.length).toBeGreaterThanOrEqual(1);
    const ownerId = ownerEntities[0].id;

    // `strapi.db.query(uid)` returns the entity repository for that model
    await runInServer(ctx.server, 'many-relations-update', 'attachRelations', {
      uid: UID_OWNER,
      id: ownerId,
      data: { members: { set: memberIds } },
    });

    const getRes = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${UID_OWNER}/${ownerDocumentId}`,
      qs: { populate: ['members'] },
    });
    expect(getRes.statusCode).toBe(200);
    expectRelationCount(getRes.body.data.members, relationCount);
  }, 120000);
});
