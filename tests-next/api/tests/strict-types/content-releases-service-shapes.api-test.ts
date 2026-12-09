/**
 * Compares the runtime shape of the `plugin::content-releases.release` and
 * `plugin::content-releases.release-action` service results with their types under strict types.
 * `probe.ts` makes the calls an application makes; each result's runtime shape must match the type
 * of its variable, read from a strict program over the built declarations (`utils/shapes.ts`).
 * Build the packages first. The services need the `cms-content-releases` license feature, so the
 * test runs in EE only.
 *
 * The services are the internal API under test: the probe runs in the server, as a server script
 * (`utils/probe-script.ts`), and the shapes come back as JSON.
 */
import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { documents, runInServer, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { setupApp, type TestApp } from '../helpers';
import { scaffoldProbe } from './utils/probe-script';
import { compareShapes, typedShapes, type Shape } from './utils/shapes';

const probeFile = path.join(__dirname, 'content-releases-service-shapes/probe.ts');

const productUID: UID.ContentType = 'api::shapes-product.shapes-product';

let ctx: TestApp;
const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'content-releases-service-shapes',
    scaffold(app) {
      scaffoldContentType(app, {
        draftAndPublish: true,
        singularName: 'shapes-product',
        pluralName: 'shapes-products',
        displayName: 'Shapes product',
        attributes: {
          name: { type: 'string' },
        },
      });
      scaffoldProbe(app, {
        name: 'content-releases-service-shapes',
        probe: probeFile,
        call: 'probeContentReleasesServices',
      });
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'cms-content-releases',
  getServer,
  'Content releases service result shapes (api)',
  () => {
    test('each result matches the type an application reads with strict types', async () => {
      const [first, second] = await Promise.all([
        documents<{ documentId: Data.DocumentID }>(ctx.server, productUID, 'create', {
          data: { name: 'First' },
        }),
        documents<{ documentId: Data.DocumentID }>(ctx.server, productUID, 'create', {
          data: { name: 'Second' },
        }),
      ]);
      const runtime = await runInServer<Record<string, Shape>>(
        ctx.server,
        'content-releases-service-shapes',
        'probe',
        [
          `${Date.now()}`,
          { contentType: productUID, documentIds: [first.documentId, second.documentId] },
        ]
      );
      const { shapes, errors } = typedShapes(probeFile, Object.keys(runtime));

      expect(errors).toEqual([]);
      // Each result has a typed `const`; the probe returns every name of its `resultNames`.
      expect(Object.keys(shapes).sort()).toEqual(Object.keys(runtime).sort());
      const rows = compareShapes(shapes, runtime);
      // Runtime keys the type leaves out (`untyped-key`) are allowed: a type may omit a key.
      expect(rows.filter((row) => row.verdict !== 'ok' && row.verdict !== 'untyped-key')).toEqual(
        []
      );
    });
  }
);
