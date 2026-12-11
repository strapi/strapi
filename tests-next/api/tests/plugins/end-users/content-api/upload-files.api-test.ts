/**
 * What an end user may do with files. Files have no owner (the upload plugin does not record which
 * end user uploaded one), so the routes that act on a file that already exists are refused for
 * every signed-in end user, whatever the role grants: the lists, one file, replacing or updating one
 * by id, and deleting one, over REST and over GraphQL. Uploading a new file is allowed for a role
 * that is granted it. A request with no credentials is the Public role's: what that role is granted
 * is an explicit decision that anyone may do it, so it is left to the grant. An API token keeps
 * what it has.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documents, stopAllServers } from '@strapi/tests-shared';

import { createClient, type Client, type TestApp } from '../../../helpers';
import { bearer } from '../utils/constants';
import { createSignedInUser, resetRoles, setRolePermissions } from '../utils/end-users-fixtures';
import { DEFAULT_AUTHENTICATED_PERMISSIONS, unconditioned } from '../utils/permissions';
import { setupPermissionsApp } from '../utils/content-api-permissions';

const FILE_UID = 'plugin::upload.file';
const UPLOAD = 'plugin::upload.content-api';
// REST answers the generic 403 of a route the caller may not use; GraphQL carries the reason
const REST_REFUSED = { status: 403, name: 'ForbiddenError' };
const REFUSED_MESSAGE =
  'Listing, reading, replacing, updating or deleting existing files is not allowed for this caller. Uploading new files is.';

describe('end-users: files and the Content API', () => {
  let ctx: TestApp;
  let rq: Client;
  let user: { token: string; documentId: string };
  let file: { id: number; documentId: string };

  const gql = (query: string, token = user.token) =>
    rq.post('/graphql', { headers: bearer(token), body: { query } });

  /** A multipart body with one small file, as a browser sends it */
  const withFile = (name: string) => {
    const form = new FormData();

    form.append(
      'files',
      new Blob([new Uint8Array([71, 73, 70, 56, 57, 97])], { type: 'image/gif' }),
      name
    );

    return form;
  };

  const upload = (name = 'new.gif', query: Record<string, string> = {}, token = user.token) => {
    const qs = new URLSearchParams(query).toString();

    return rq.request(`/api/upload${qs ? `?${qs}` : ''}`, {
      method: 'POST',
      headers: bearer(token),
      formData: withFile(name),
    });
  };

  beforeAll(async () => {
    ctx = await setupPermissionsApp({
      name: 'upload-files',
      graphql: true,
      seed: { apiTokens: [{ name: 'end-users-files-full', type: 'full-access' }] },
    });
    rq = createClient(ctx.server);

    // Every action the upload plugin offers on the Content API, granted to Authenticated: the
    // refusal is not the role's, it holds whatever is granted
    await setRolePermissions(ctx.server, 'authenticated', [
      ...DEFAULT_AUTHENTICATED_PERMISSIONS,
      ...['find', 'findOne', 'upload', 'destroy'].map((action) =>
        unconditioned(`${UPLOAD}.${action}`)
      ),
    ]);

    user = await createSignedInUser(rq, 'files@example.com');
    // A file that exists already, uploaded with an API token
    const uploaded = await upload('old.gif', {}, ctx.seeded.apiTokens[0].accessKey);

    expect(uploaded.status).toBe(201);

    file = uploaded.body[0];
  });

  afterAll(stopAllServers);

  it.each([
    ['the list', '/api/upload/files'],
    ['the paged list', '/api/upload/files/page'],
    ['one file', () => `/api/upload/files/${file.documentId}`],
  ])('refuses %s with 403, whatever the role grants', async (_name, route) => {
    const res = await rq.get(typeof route === 'function' ? route() : route, {
      headers: bearer(user.token),
    });

    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject(REST_REFUSED);
  });

  it('refuses replacing a file by id, updating its info by id, and deleting it', async () => {
    const replaced = await upload('again.gif', { id: String(file.id) });

    expect(replaced.status).toBe(403);
    expect(replaced.body.error).toMatchObject(REST_REFUSED);

    const updated = await rq.post(`/api/upload?id=${file.id}`, {
      headers: bearer(user.token),
      body: { fileInfo: { name: 'renamed' } },
    });

    expect(updated.status).toBe(403);

    const deleted = await rq.delete(`/api/upload/files/${file.documentId}`, {
      headers: bearer(user.token),
    });

    expect(deleted.status).toBe(403);
    expect(deleted.body.error).toMatchObject(REST_REFUSED);

    // None of it changed the file
    expect(
      await documents(ctx.server, FILE_UID as never, 'findOne', { documentId: file.documentId })
    ).toMatchObject({ name: 'old.gif' });
  });

  it('still uploads a new file', async () => {
    const res = await upload();

    expect(res.status).toBe(201);
    expect(res.body[0]).toMatchObject({ name: 'new.gif' });
  });

  it('refuses the GraphQL counterparts', async () => {
    const queries = [
      '{ uploadFiles { documentId } }',
      '{ uploadFiles_connection { nodes { documentId } } }',
      `{ uploadFile(documentId: "${file.documentId}") { documentId } }`,
      `mutation { updateUploadFile(id: "${file.documentId}", info: { name: "renamed" }) { documentId } }`,
      `mutation { deleteUploadFile(id: "${file.documentId}") { documentId } }`,
    ];

    for (const query of queries) {
      const res = await gql(query);

      expect({ query, refused: res.body.errors?.[0]?.message }).toEqual({
        query,
        refused: REFUSED_MESSAGE,
      });
    }

    expect(
      await documents(ctx.server, FILE_UID as never, 'findOne', { documentId: file.documentId })
    ).toMatchObject({ name: 'old.gif' });
  });

  it('leaves an API token what it has', async () => {
    const { accessKey } = ctx.seeded.apiTokens[0];

    const listed = await rq.get('/api/upload/files', { headers: bearer(accessKey) });

    expect(listed.status).toBe(200);
    expect(listed.body.map((entry: { name: string }) => entry.name)).toContain('old.gif');
  });

  describe('a request with no credentials (the Public role)', () => {
    afterAll(async () => {
      await resetRoles(ctx.server);
    });

    it('is refused by the role when it grants nothing', async () => {
      await setRolePermissions(ctx.server, 'public', []);

      const res = await rq.get('/api/upload/files');

      expect(res.status).toBe(403);
    });

    it('is allowed what the Public role is granted, which is an explicit decision that anyone may', async () => {
      await setRolePermissions(ctx.server, 'public', [
        unconditioned(`${UPLOAD}.find`),
        unconditioned(`${UPLOAD}.findOne`),
      ]);

      const listed = await rq.get('/api/upload/files');

      expect(listed.status).toBe(200);
      expect(listed.body.map((entry: { name: string }) => entry.name)).toContain('old.gif');

      const one = await rq.get(`/api/upload/files/${file.documentId}`);

      expect(one.status).toBe(200);
      expect(one.body).toMatchObject({ name: 'old.gif' });

      // A route the role is not granted is still the role's refusal
      const deleted = await rq.delete(`/api/upload/files/${file.documentId}`);

      expect(deleted.status).toBe(403);
    });

    it('does not change what a signed-in user gets from the same grant', async () => {
      const res = await rq.get('/api/upload/files', { headers: bearer(user.token) });

      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject(REST_REFUSED);
    });
  });
});
