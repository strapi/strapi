/**
 * Requests that used to crash the develop process: an enumeration without values, and a
 * content-type.update listener that throws after a kind change
 */

import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../helpers';
import type { Rq } from '../content-manager/utils/rq';
import { bootId, createAdminRq, ignoreSchemaFileChanges, waitForRestart } from './utils/restart';

const CT_UID: UID.ContentType = 'api::crash-guard.crash-guard';
const COMPONENT_UID: UID.Component = 'crashguard.level';

let ctx: TestApp;
let rq: Rq;

const contentType = (
  kind: 'collectionType' | 'singleType',
  attributes: Record<string, unknown>
) => ({
  displayName: 'Crash Guard',
  singularName: 'crash-guard',
  pluralName: 'crash-guards',
  kind,
  draftAndPublish: false,
  attributes,
});

const getContentType = (uid: UID.ContentType) =>
  rq({ method: 'GET', url: `/content-type-builder/content-types/${uid}` });

const getComponent = (uid: UID.Component) =>
  rq({ method: 'GET', url: `/content-type-builder/components/${uid}` });

describe('Content Type Builder - crash guards', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'ctb-crash-guards',
      scaffold(app) {
        ignoreSchemaFileChanges(app);
        scaffoldServerScript(app, path.join(__dirname, 'server/crash-guards.js'));
      },
    });
    rq = await createAdminRq(ctx.server);
  });

  afterAll(stopAllServers);

  describe('enumeration without values', () => {
    test.each([
      ['missing', { type: 'enumeration' }],
      ['null', { type: 'enumeration', enum: null }],
    ])('POST /content-types answers a validation error when enum is %s', async (_, level) => {
      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/content-types',
        body: { contentType: contentType('collectionType', { level }) },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        details: {
          errors: expect.arrayContaining([
            expect.objectContaining({ path: ['contentType', 'attributes', 'level', 'enum'] }),
          ]),
        },
      });
      expect((await getContentType(CT_UID)).statusCode).toBe(404);
    });

    test('POST /components answers a validation error when enum is missing', async () => {
      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/components',
        body: {
          component: {
            category: 'crashguard',
            displayName: 'Level',
            icon: 'cube',
            attributes: { level: { type: 'enumeration' } },
          },
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        details: {
          errors: expect.arrayContaining([
            expect.objectContaining({ path: ['component', 'attributes', 'level', 'enum'] }),
          ]),
        },
      });
      expect((await getComponent(COMPONENT_UID)).statusCode).toBe(404);
    });
  });

  describe('kind change with a throwing content-type.update listener', () => {
    beforeAll(async () => {
      const previousBootId = await bootId(ctx.server);

      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/content-types',
        body: { contentType: contentType('collectionType', { title: { type: 'string' } }) },
      });
      expect(res.statusCode).toBe(201);

      rq = await waitForRestart(ctx.server, previousBootId);
    });

    test('PUT /content-types/:uid saves the kind change and logs the listener error', async () => {
      await runInServer(ctx.server, 'crash-guards', 'addThrowingListener');
      const logMark = ctx.server.logMark();
      const previousBootId = await bootId(ctx.server);

      const res = await rq({
        method: 'PUT',
        url: `/content-type-builder/content-types/${CT_UID}`,
        body: { contentType: contentType('singleType', { title: { type: 'string' } }) },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body).toEqual({ data: { uid: CT_UID } });
      await vi.waitFor(() => {
        expect(stripVTControlCharacters(ctx.server.logs(logMark))).toMatch(
          /\] error: A content-type\.update listener failed: crash guard listener failed$/m
        );
      });

      rq = await waitForRestart(ctx.server, previousBootId);

      const saved = await getContentType(CT_UID);
      expect(saved.statusCode).toBe(200);
      expect(saved.body.data.schema.kind).toBe('singleType');
    });
  });
});
