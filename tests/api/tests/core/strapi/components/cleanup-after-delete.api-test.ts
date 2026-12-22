import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldComponent,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;

const restart = async () => {
  await ctx.server.restart();

  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
};

const compoSchema = {
  category: 'default',
  displayName: 'temporarycomponent',
  attributes: {
    title: { type: 'string', required: false },
  },
};

const componentUID: UID.Component = `${compoSchema.category}.${compoSchema.displayName}`;

const compoKeepSchema = {
  category: 'default',
  displayName: 'keepcomponent',
  attributes: {
    title: { type: 'string', required: false },
  },
};

const componentKeepUID: UID.Component = `${compoKeepSchema.category}.${compoKeepSchema.displayName}`;

const contentType = {
  displayName: 'contentwithcomponent',
  singularName: 'contentwithcomponent',
  pluralName: 'contentwithcomponents',
  // draftAndPublish: true,
  attributes: {
    tempcomp: {
      type: 'component',
      component: componentUID,
      required: false,
      repeatable: true,
    },
    keepcomp: {
      type: 'component',
      component: componentKeepUID,
      required: false,
      repeatable: true,
    },
  },
};

const testCollectionTypeUID: UID.ContentType = `api::${contentType.singularName}.${contentType.singularName}`;

type ComponentRow = { component_type: string };

const SCRIPT = 'cleanup-after-delete';

const selectAll = (table: string) =>
  runInServer<ComponentRow[]>(ctx.server, SCRIPT, 'selectAll', { table });
const rawSelectAll = (table: string) =>
  runInServer<ComponentRow[]>(ctx.server, SCRIPT, 'rawSelectAll', { table });
const hasTable = (table: string) => runInServer<boolean>(ctx.server, SCRIPT, 'hasTable', { table });

beforeAll(async () => {
  ctx = await setupApp({
    name: 'components-cleanup-after-delete',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/cleanup-after-delete.js'));
      // Create the permanent component
      scaffoldComponent(app, {
        uid: componentKeepUID,
        displayName: compoKeepSchema.displayName,
        collectionName: 'components_default_keepcomponents',
        attributes: compoKeepSchema.attributes,
      });
    },
  });

  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
});

afterAll(stopAllServers);

describe('Component Deletion and Cleanup Test', () => {
  test('Create and delete component, then verify cleanup', async () => {
    // Create a component
    const compoResult = await rq({
      method: 'POST',
      url: '/content-type-builder/components',
      body: {
        component: compoSchema,
      },
    });

    expect(compoResult.statusCode).toBe(201);
    expect(compoResult.body).toEqual({
      data: {
        uid: componentUID,
      },
    });

    await restart();

    // Create content type with the component
    const ctResult = await rq({
      method: 'POST',
      url: '/content-type-builder/content-types',
      body: {
        contentType,
      },
    });

    expect(ctResult.statusCode).toBe(201);
    expect(ctResult.body).toEqual({
      data: {
        uid: testCollectionTypeUID,
      },
    });

    await restart();

    // Create an entry with the component
    const entryData = {
      tempcomp: [{ title: 'Sample One' }, { title: 'Sample Two' }],
      keepcomp: [{ title: 'Sample Three' }, { title: 'Sample Four' }],
    };

    const entryRes = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${testCollectionTypeUID}`,
      body: entryData,
    });

    expect(entryRes.statusCode).toBe(201);

    // Query the content type's components table to check for the entry's component data
    const dbResultBeforeDeletion = await selectAll(`${contentType.pluralName}_cmps`);

    // Verify data for the components exists in the database
    expect(dbResultBeforeDeletion.filter((row) => row.component_type === componentUID).length).toBe(
      2
    );
    expect(
      dbResultBeforeDeletion.filter((row) => row.component_type === componentKeepUID).length
    ).toBe(2);

    // Delete the component
    const deleteComponentRes = await rq({
      method: 'DELETE',
      url: `/content-type-builder/components/${componentUID}`,
    });

    expect(deleteComponentRes.statusCode).toBe(200);
    expect(deleteComponentRes.body).toEqual({
      data: { uid: componentUID },
    });

    await restart();

    // Verify the component is no longer accessible
    const fetchDeletedComponentRes = await rq({
      method: 'GET',
      url: `/content-type-builder/components/${componentUID}`,
    });

    expect(fetchDeletedComponentRes.statusCode).toBe(404);
    expect(fetchDeletedComponentRes.body).toEqual({
      error: 'component.notFound',
    });

    // Ensure data related to the deleted component is no longer in the database
    const dbResult = await rawSelectAll(`${contentType.pluralName}_cmps`);

    // Ensure table for the deleted component no longer exists
    const tempComponentTableExists = await hasTable('components_default_temporarycomponents');
    expect(tempComponentTableExists).toBe(false);

    // Ensure table for the retained component still exists
    const keepComponentTableExists = await hasTable('components_default_keepcomponents');
    expect(keepComponentTableExists).toBe(true);

    // Verify our content type has no references to the deleted component
    const hasDeletedComponentData = dbResult.some((row) => row.component_type === componentUID);
    expect(hasDeletedComponentData).toBe(false);

    // Recreate the component
    const recreatedComponentResult = await rq({
      method: 'POST',
      url: '/content-type-builder/components',
      body: {
        component: compoSchema,
      },
    });

    expect(recreatedComponentResult.statusCode).toBe(201);
    expect(recreatedComponentResult.body).toEqual({
      data: {
        uid: componentUID,
      },
    });

    await restart();

    // Update content type to add it back to confirm it works (no remnants blocking it)
    const updatedContentTypeResult = await rq({
      method: 'PUT',
      url: `/content-type-builder/content-types/${testCollectionTypeUID}`,
      body: {
        contentType,
      },
    });

    expect(updatedContentTypeResult.statusCode).toBe(201);
    expect(updatedContentTypeResult.body).toEqual({
      data: {
        uid: testCollectionTypeUID,
      },
    });
  });
});
