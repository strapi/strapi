/**
 * A Content-Type Builder save refused after it wrote files rolls them back and answers 400. The
 * files on disk are then the ones the server loaded, so `strapi develop` must not restart, and a
 * later change must still restart it. Unlike the other files of this folder, this app does not
 * ignore its schema files: the file watcher sees every write of the save and of its rollback.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldComponent, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';
import type { Rq } from '../content-manager/utils/rq';
import { bootId, createAdminRq, expectNoRestart, waitForRestart } from './utils/restart';

const ARTICLE: UID.ContentType = 'api::article.article';
const NOTE: UID.ContentType = 'api::note.note';
const REFUSED: UID.ContentType = 'api::refused.refused';
const PART: UID.Component = 'parts.part';

let ctx: TestApp;
let rq: Rq;

/**
 * A new component of each save goes to `src/components/blocked/blocked.json`. A directory there
 * makes its write fail with EISDIR once the other files of the save are written, and the
 * Content-Type Builder rolls them back.
 */
const BLOCKED_COMPONENT = {
  tmpUID: 'tmp-blocked',
  category: 'blocked',
  displayName: 'Blocked',
  icon: 'cube',
  attributes: { label: { type: 'string' } },
};

const BLOCKED_ATTRIBUTE = { type: 'component', repeatable: false, component: 'tmp-blocked' };

const blockedCategoryDir = () => path.join(ctx.app.dir, 'src', 'components', 'blocked');

const getSchema = async (url: string) => {
  const res = await rq({ method: 'GET', url });
  expect(res.statusCode).toBe(200);
  return res.body.data.schema;
};

const refusedSaves: Array<{ name: string; save: () => ReturnType<Rq> }> = [
  {
    // Writes the generated API and the schema of the new content type, then removes them
    name: 'POST /content-types',
    save: () =>
      rq({
        method: 'POST',
        url: '/content-type-builder/content-types',
        body: {
          contentType: {
            displayName: 'Refused',
            singularName: 'refused',
            pluralName: 'refuseds',
            attributes: { title: { type: 'string' }, blocked: BLOCKED_ATTRIBUTE },
          },
          components: [BLOCKED_COMPONENT],
        },
      }),
  },
  {
    name: 'PUT /content-types/:uid',
    save: () =>
      rq({
        method: 'PUT',
        url: `/content-type-builder/content-types/${ARTICLE}`,
        body: {
          contentType: {
            displayName: 'Refused article',
            singularName: 'article',
            pluralName: 'articles',
            attributes: { title: { type: 'string' }, blocked: BLOCKED_ATTRIBUTE },
          },
          components: [BLOCKED_COMPONENT],
        },
      }),
  },
  {
    name: 'PUT /components/:uid',
    save: () =>
      rq({
        method: 'PUT',
        url: `/content-type-builder/components/${PART}`,
        body: {
          component: {
            category: 'parts',
            displayName: 'Refused part',
            icon: 'cube',
            attributes: { label: { type: 'string' }, blocked: BLOCKED_ATTRIBUTE },
          },
          components: [BLOCKED_COMPONENT],
        },
      }),
  },
  {
    // Removes the schema of the deleted content type, then restores it and its API folder
    name: 'POST /update-schema that deletes a content type',
    save: () =>
      rq({
        method: 'POST',
        url: '/content-type-builder/update-schema',
        body: {
          data: {
            contentTypes: [{ action: 'delete', uid: NOTE }],
            components: [
              {
                action: 'create',
                uid: 'blocked.blocked',
                category: 'blocked',
                displayName: 'Blocked',
                icon: 'cube',
                attributes: [{ action: 'create', name: 'label', properties: { type: 'string' } }],
              },
            ],
          },
        },
      }),
  },
];

describe('Content Type Builder - refused save under strapi develop', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'ctb-refused-save',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'article',
          attributes: { title: { type: 'string' } },
        });
        scaffoldContentType(app, { singularName: 'note', attributes: { body: { type: 'text' } } });
        scaffoldComponent(app, {
          uid: PART,
          icon: 'cube',
          attributes: { label: { type: 'string' } },
        });
      },
    });
    rq = await createAdminRq(ctx.server);
  });

  afterAll(stopAllServers);

  test.each(refusedSaves)('$name: the rollback does not restart the server', async ({ save }) => {
    const previousBootId = await bootId(ctx.server);

    fs.mkdirSync(path.join(blockedCategoryDir(), 'blocked.json'), { recursive: true });

    try {
      const res = await save();

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ error: 'Invalid schema edition' });
    } finally {
      fs.rmSync(blockedCategoryDir(), { recursive: true, force: true });
    }

    await expectNoRestart(ctx.server, previousBootId);
  });

  test('A schema file edited after the refused saves restarts the server', async () => {
    const previousBootId = await bootId(ctx.server);
    const schemaFile = path.join(
      ctx.app.dir,
      'src',
      'api',
      'article',
      'content-types',
      'article',
      'schema.json'
    );
    const schema = JSON.parse(fs.readFileSync(schemaFile, 'utf8'));
    schema.info.displayName = 'Edited article';
    fs.writeFileSync(schemaFile, JSON.stringify(schema, null, 2));

    rq = await waitForRestart(ctx.server, previousBootId);

    // The new boot loaded the files the rollbacks left
    const article = await getSchema(`/content-type-builder/content-types/${ARTICLE}`);
    expect(article.displayName).toBe('Edited article');
    expect(article.attributes).not.toHaveProperty('blocked');

    const part = await getSchema(`/content-type-builder/components/${PART}`);
    expect(part.displayName).toBe('Part');
    expect(part.attributes).not.toHaveProperty('blocked');

    const note = await getSchema(`/content-type-builder/content-types/${NOTE}`);
    expect(note.displayName).toBe('Note');
    expect(fs.existsSync(path.join(ctx.app.dir, 'src', 'api', 'note', 'routes', 'note.js'))).toBe(
      true
    );

    const refused = await rq({
      method: 'GET',
      url: `/content-type-builder/content-types/${REFUSED}`,
    });
    expect(refused.statusCode).toBe(404);
    expect(fs.existsSync(path.join(ctx.app.dir, 'src', 'api', 'refused'))).toBe(false);
  });
});
