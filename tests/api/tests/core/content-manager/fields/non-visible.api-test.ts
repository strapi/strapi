/**
 * This test will use non visible fields and validate they can be filtered and sorted by
 */

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;

const ct = {
  displayName: 'nonvisible',
  singularName: 'nonvisible',
  pluralName: 'nonvisibles',
  attributes: {
    field: {
      type: 'string',
      visible: false,
      writable: true,
    },
    name: {
      type: 'string',
    },
  },
};

let rq1: Rq;
let user1: { id: Data.ID };
let user2: { id: Data.ID };

const createEntry = async (data: Record<string, unknown>) => {
  return queryDb(ctx.server, 'api::nonvisible.nonvisible', 'create', {
    data,
  });
};

/**
 * == Test Suite Overview ==
 *
 * N°   Description
 * -------------------------------------------
 * 1.  Filters by non visible field (successfully)
 * 2.  Filters by created_by (successfully)
 * 3.  Filters by updated_by (successfully)
 */

describe('Test non visible fields', () => {
  beforeAll(async () => {
    const userInfo = {
      email: 'test@strapi.io',
      password: 'Testing123!',
      firstname: 'test',
      lastname: 'strapi',
      roles: ['strapi-super-admin'],
    };

    ctx = await setupApp({
      name: 'cm-fields-non-visible',
      scaffold(app) {
        scaffoldContentType(app, ct);
      },
      seed: {
        adminUsers: [userInfo, { ...userInfo, email: 'test2@strapi.io' }],
      },
    });

    [user1, user2] = ctx.seeded.adminUsers;

    rq1 = asRq(await createAdminClient(ctx.server, userInfo));

    await createEntry({ field: 'entry1', createdBy: user1.id, updatedBy: user1.id });
    await createEntry({ field: 'entry2', createdBy: user2.id, updatedBy: user2.id });
  });

  afterAll(stopAllServers);

  test('User can filter by non visible and writable fields ', async () => {
    const res = await rq1.get(
      `/content-manager/collection-types/api::nonvisible.nonvisible?filters[field][$eq]=entry1`
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.results.length).toBe(1);
    expect(res.body.results[0].field).toBe('entry1');
  });

  test('User can filter by createdBy field ', async () => {
    const res = await rq1.get(
      `/content-manager/collection-types/api::nonvisible.nonvisible?filters[createdBy][id][$eq]=${user1.id}`
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.results.length).toBe(1);
    expect(res.body.results[0].createdBy.id).toBe(user1.id);
  });

  test('User can filter by updatedBy field ', async () => {
    const res = await rq1.get(
      `/content-manager/collection-types/api::nonvisible.nonvisible?filters[updatedBy][id][$eq]=${user1.id}`
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.results.length).toBe(1);
    expect(res.body.results[0].updatedBy.id).toBe(user1.id);
  });
});
