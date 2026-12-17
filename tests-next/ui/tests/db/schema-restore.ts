import { appPaths, changedAppFiles, type Server } from '@strapi/tests-shared';
import type { Page } from '@playwright/test';

import { accessToken, expect } from '../../fixtures';
import { UI_APP_NAME } from '../../fixtures/app';
import { ContentTypeBuilderPage } from '../../pages';

/** The field the schema-restore self-tests add to Cat in the Content-Type Builder. */
export const PROBE_FIELD = 'schemaRestoreProbe';

/** Adds PROBE_FIELD to Cat and saves: the server writes `src` and restarts. */
export const addProbeField = async (page: Page) => {
  const builder = new ContentTypeBuilderPage(page);
  await page.goto('/admin');
  await builder.open('Cat');
  await builder.addField('Text');
  await builder.fieldDialog.name.fill(PROBE_FIELD);
  await builder.fieldDialog.finish();
  await builder.save();
};

/** The attributes of Cat in the schema the running server loaded. */
export const catAttributes = async (server: Server, adminState: string) => {
  const res = await fetch(`${server.url}/content-type-builder/content-types/api::cat.cat`, {
    headers: { authorization: `Bearer ${accessToken(adminState)}` },
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: { schema: { attributes: Record<string, unknown> } } };
  return body.data.schema.attributes;
};

/** The worker's app is the template's: same `src`, and a server that loaded its schema. */
export const expectTemplateApp = async (server: Server, adminState: string) => {
  expect(changedAppFiles(appPaths(UI_APP_NAME), server.app)).toEqual([]);
  expect(await catAttributes(server, adminState)).not.toHaveProperty(PROBE_FIELD);
};
