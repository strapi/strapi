/**
 * Compares the runtime shape of the `admin::role`, `admin::user`, `admin::permission` and
 * `admin::api-token` service results with their types under strict types. `probe.ts` makes the calls
 * an application makes; each result's runtime shape must match the type of its variable, read from a
 * strict program over the built declarations (`utils/shapes.ts`). Build the packages first.
 *
 * The services are the internal API under test: the probe runs in the server, as a server script
 * (`utils/probe-script.ts`), and the shapes come back as JSON.
 */
import path from 'node:path';

import { editionFromEnv, runInServer, stopAllServers } from '@strapi/tests-shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { setupApp, type TestApp } from '../helpers';
import { scaffoldProbe } from './utils/probe-script';
import { compareShapes, typedShapes, withJsonDates, type Shape } from './utils/shapes';

const edition = editionFromEnv().toUpperCase();

const probeFile = path.join(__dirname, 'admin-service-shapes/probe.ts');
const controlFile = path.join(__dirname, 'shape-control/probe.ts');

let ctx: TestApp;
let runtime: Record<string, Shape>;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'admin-service-shapes',
    scaffold(app) {
      scaffoldProbe(app, {
        name: 'admin-service-shapes',
        probe: probeFile,
        call: 'probeAdminServices',
      });
      scaffoldProbe(app, { name: 'shape-control', probe: controlFile, call: 'probeShapeControl' });
    },
  });
  runtime = await runInServer(ctx.server, 'admin-service-shapes', 'probe', [`${Date.now()}`]);
});

afterAll(stopAllServers);

describe(`Admin service result shapes (api, ${edition})`, () => {
  test('each result matches the type an application reads with strict types', () => {
    const { shapes, errors } = typedShapes(probeFile, Object.keys(runtime));

    expect(errors).toEqual([]);
    // Each result has a typed `const`; the probe returns every name of its `resultNames`.
    expect(Object.keys(shapes).sort()).toEqual(Object.keys(runtime).sort());
    const rows = compareShapes(shapes, runtime);
    // Runtime keys the type leaves out (`untyped-key`) are allowed: a type may omit a key.
    expect(rows.filter((row) => row.verdict !== 'ok' && row.verdict !== 'untyped-key')).toEqual([]);
  });

  test('the shapes are described in the server, before JSON changes them (negative control)', async () => {
    const control = await runInServer<Record<string, Shape>>(ctx.server, 'shape-control', 'probe');

    expect(control).toEqual({
      date: { kind: 'date' },
      undefinedKey: { kind: 'object', props: { key: { kind: 'undefined' } } },
    });
    const { shapes, errors } = typedShapes(controlFile, Object.keys(control));
    expect(errors).toEqual([]);
    expect(compareShapes(shapes, control).filter((row) => row.verdict !== 'ok')).toEqual([]);
    // Described after JSON, the date is a string, and its `Date` type no longer matches.
    expect(compareShapes(shapes, withJsonDates(control))).toContainEqual({
      path: 'date',
      verdict: 'mismatch',
      typed: 'date',
      runtime: 'string',
    });
  });
});
