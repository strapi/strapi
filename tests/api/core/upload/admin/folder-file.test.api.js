'use strict';

const fs = require('fs');
const path = require('path');

const { createTestBuilder } = require('api-tests/builder');
const { createStrapiInstance } = require('api-tests/strapi');
const { createAuthRequest } = require('api-tests/request');
const { createUtils } = require('api-tests/utils');

let strapi;
let rq;
let utils;

const dogModel = {
  displayName: 'Dog',
  singularName: 'dog',
  pluralName: 'dogs',
  kind: 'collectionType',
  attributes: {
    profilePicture: {
      type: 'media',
    },
  },
};

const data = {
  folders: [],
  files: [],
};

const createFolder = async (name, parent = null) => {
  const res = await rq({
    method: 'POST',
    url: '/upload/folders',
    body: { name, parent },
  });
  return res.body.data;
};

const createAFile = async (parent = null) => {
  const res = await rq({
    method: 'POST',
    url: '/upload',
    formData: {
      files: fs.createReadStream(path.join(__dirname, '../utils/rec.jpg')),
      fileInfo: JSON.stringify({ folder: parent }),
    },
  });
  return res.body[0];
};

// Delete the folder (as another admin would) right after the request validation has checked
// that it exists, so the request handler looks up a folder that is gone.
const deleteFolderOnceValidated = async (folderId, request) => {
  const folderService = strapi.plugin('upload').service('folder');
  const originalExists = folderService.exists;
  let deleteRes;
  folderService.exists = async (...args) => {
    const exists = await originalExists.apply(folderService, args);
    if (exists === true && deleteRes === undefined) {
      deleteRes = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: { folderIds: [folderId] },
      });
    }
    return exists;
  };

  try {
    const res = await request();
    return { res, deleteRes };
  } finally {
    folderService.exists = originalExists;
  }
};

describe('Bulk actions for folders & files', () => {
  const builder = createTestBuilder();

  beforeAll(async () => {
    await builder.addContentType(dogModel).build();
    strapi = await createStrapiInstance();
    rq = await createAuthRequest({ strapi });
    utils = createUtils(strapi);
  });

  afterAll(async () => {
    await rq({
      method: 'POST',
      url: '/upload/actions/bulk-delete',
      body: {
        folderIds: data.folders.map((f) => f.id),
      },
    });

    await strapi.destroy();
    await builder.cleanup();
  });

  describe('delete', () => {
    describe('permissions', () => {
      let ownerReq;
      let restrictedReq;
      let mediaOwnerRole;
      const users = [];

      beforeAll(async () => {
        mediaOwnerRole = await utils.createRole({
          name: 'MediaOwner',
          description: 'Can only manage assets they created',
        });

        await utils.assignPermissionsToRole(mediaOwnerRole.id, [
          {
            action: 'plugin::upload.read',
            subject: null,
            conditions: ['admin::is-creator'],
            properties: {},
          },
          {
            action: 'plugin::upload.assets.create',
            subject: null,
            conditions: [],
            properties: {},
          },
          {
            action: 'plugin::upload.assets.update',
            subject: null,
            conditions: ['admin::is-creator'],
            properties: {},
          },
        ]);

        const owner = await utils.createUser({
          firstname: 'media-owner',
          lastname: 'media-owner',
          email: 'media-owner@strapi.io',
          password: 'MediaOwner1!',
          isActive: true,
          roles: [mediaOwnerRole.id],
        });
        const restricted = await utils.createUser({
          firstname: 'restricted-media-owner',
          lastname: 'restricted-media-owner',
          email: 'restricted-media-owner@strapi.io',
          password: 'RestrictedMediaOwner1!',
          isActive: true,
          roles: [mediaOwnerRole.id],
        });
        users.push(owner, restricted);

        ownerReq = await createAuthRequest({
          strapi,
          userInfo: { email: owner.email, password: 'MediaOwner1!' },
        });
        restrictedReq = await createAuthRequest({
          strapi,
          userInfo: { email: restricted.email, password: 'RestrictedMediaOwner1!' },
        });
      });

      afterAll(async () => {
        await utils.deleteUsersById(users.map(({ id }) => id));
        await utils.deleteRolesById([mediaOwnerRole.id]);
      });

      test('Cannot delete a folder containing an asset created by another user', async () => {
        const folderRes = await ownerReq({
          method: 'POST',
          url: '/upload/folders',
          body: { name: 'folder-containing-foreign-assets', parent: null },
        });
        expect(folderRes.statusCode).toBe(201);
        const folder = folderRes.body.data;
        data.folders.push(folder);

        const uploadToFolder = (request) =>
          request({
            method: 'POST',
            url: '/upload',
            formData: {
              files: fs.createReadStream(path.join(__dirname, '../utils/rec.jpg')),
              fileInfo: JSON.stringify({ folder: folder.id }),
            },
          });

        const ownerUpload = await uploadToFolder(ownerReq);
        const restrictedUpload = await uploadToFolder(restrictedReq);
        expect(ownerUpload.statusCode).toBe(201);
        expect(restrictedUpload.statusCode).toBe(201);

        const ownerFile = ownerUpload.body[0];
        const restrictedFile = restrictedUpload.body[0];

        const res = await restrictedReq({
          method: 'POST',
          url: '/upload/actions/bulk-delete',
          body: { folderIds: [folder.id] },
        });

        expect(res.statusCode).toBe(403);
        expect(res.body.error).toMatchObject({
          name: 'PolicyError',
          message: 'FolderContainsUnauthorizedAssetsError',
        });

        const [folderAfter, ownerFileAfter, restrictedFileAfter] = await Promise.all([
          rq({ method: 'GET', url: `/upload/folders/${folder.id}` }),
          rq({ method: 'GET', url: `/upload/files/${ownerFile.id}` }),
          rq({ method: 'GET', url: `/upload/files/${restrictedFile.id}` }),
        ]);

        expect(folderAfter.statusCode).toBe(200);
        expect(ownerFileAfter.statusCode).toBe(200);
        expect(restrictedFileAfter.statusCode).toBe(200);
      });
    });

    test('Can delete folders and files', async () => {
      const folder1 = await createFolder('folder-a-1', null);
      const folder1a = await createFolder('folder-a-1a', folder1.id);
      const folder1b = await createFolder('folder-a-1b', folder1.id);
      const folder1a1 = await createFolder('folder-a-1a1', folder1a.id);
      const file1 = await createAFile(null);
      const file1b = await createAFile(folder1b.id);
      const file1a = await createAFile(folder1a.id);
      const file1a1 = await createAFile(folder1a1.id);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: {
          fileIds: [file1.id],
          folderIds: [folder1a.id],
        },
      });

      expect(res.body.data).toMatchObject({
        files: [
          {
            alternativeText: null,
            caption: null,
            createdAt: expect.anything(),
            ext: '.jpg',
            folderPath: '/',
            formats: null,
            hash: expect.anything(),
            height: 20,
            id: file1.id,
            mime: 'image/jpeg',
            name: 'rec.jpg',
            previewUrl: null,
            provider: 'local',
            provider_metadata: null,
            size: 0.27,
            updatedAt: expect.anything(),
            url: expect.anything(),
            width: 20,
          },
        ],
        folders: [
          {
            id: folder1a.id,
            name: 'folder-a-1a',
            path: expect.anything(),
            pathId: expect.any(Number),
            createdAt: expect.anything(),
            updatedAt: expect.anything(),
          },
        ],
      });

      const resFolder = await rq({
        method: 'GET',
        url: '/upload/folders',
      });

      const existingfoldersIds = resFolder.body.data.map((f) => f.id);
      expect(existingfoldersIds).toEqual(expect.not.arrayContaining([folder1a.id, folder1a1.id]));
      expect(existingfoldersIds).toEqual(expect.arrayContaining([folder1.id, folder1b.id]));

      const resFiles = await rq({
        method: 'GET',
        url: '/upload/files',
        qs: {
          pageSize: 100,
        },
      });

      const existingfilesIds = resFiles.body.results.map((f) => f.id);
      expect(existingfilesIds).toEqual(
        expect.not.arrayContaining([file1.id, file1a.id, file1a1.id])
      );
      expect(existingfilesIds).toEqual(expect.arrayContaining([file1b.id]));

      data.folders.push(folder1, folder1b);
      data.files.push(file1b);
    });

    test('Can delete only files', async () => {
      const file = await createAFile(null);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: {
          fileIds: [file.id],
        },
      });

      expect(res.body.data).toMatchObject({
        files: [
          {
            alternativeText: null,
            caption: null,
            createdAt: expect.anything(),
            ext: '.jpg',
            folderPath: '/',
            formats: null,
            hash: expect.anything(),
            height: 20,
            id: file.id,
            mime: 'image/jpeg',
            name: 'rec.jpg',
            previewUrl: null,
            provider: 'local',
            provider_metadata: null,
            size: 0.27,
            updatedAt: expect.anything(),
            url: expect.anything(),
            width: 20,
          },
        ],
        folders: [],
      });

      const resFiles = await rq({
        method: 'GET',
        url: '/upload/files',
        qs: {
          pageSize: 100,
        },
      });

      const existingfilesIds = resFiles.body.results.map((f) => f.id);
      expect(existingfilesIds).toEqual(expect.not.arrayContaining([file.id]));
    });

    test('Cannot bulk-delete files when any file is referenced by content', async () => {
      const referencedFile = await createAFile(null);
      const unreferencedFile = await createAFile(null);
      let dogEntity;

      try {
        dogEntity = await strapi.db.query('api::dog.dog').create({
          data: {
            profilePicture: referencedFile.id,
          },
        });

        const res = await rq({
          method: 'POST',
          url: '/upload/actions/bulk-delete',
          body: {
            fileIds: [unreferencedFile.id, referencedFile.id],
          },
        });

        expect(res.statusCode).toBe(400);

        const remainingFiles = await Promise.all(
          [referencedFile.id, unreferencedFile.id].map((id) =>
            strapi.db.query('plugin::upload.file').findOne({
              where: { id },
            })
          )
        );

        expect(remainingFiles.every(Boolean)).toBe(true);
      } finally {
        if (dogEntity) {
          await strapi.db.query('api::dog.dog').delete({ where: { id: dogEntity.id } });
        }

        await Promise.all(
          [referencedFile.id, unreferencedFile.id].map((id) =>
            rq({
              method: 'DELETE',
              url: `/upload/files/${id}`,
            })
          )
        );
      }
    });

    test('Cannot delete a folder containing a file referenced by content', async () => {
      const folder = await createFolder('folder-with-referenced-file', null);
      const file = await createAFile(folder.id);
      let dogEntity;

      try {
        dogEntity = await strapi.db.query('api::dog.dog').create({
          data: {
            profilePicture: file.id,
          },
        });

        const res = await rq({
          method: 'POST',
          url: '/upload/actions/bulk-delete',
          body: {
            folderIds: [folder.id],
          },
        });

        expect(res.statusCode).toBe(400);

        const [folderAfter, fileAfter] = await Promise.all([
          rq({ method: 'GET', url: `/upload/folders/${folder.id}` }),
          rq({ method: 'GET', url: `/upload/files/${file.id}` }),
        ]);

        expect(folderAfter.statusCode).toBe(200);
        expect(fileAfter.statusCode).toBe(200);
      } finally {
        if (dogEntity) {
          await strapi.db.query('api::dog.dog').delete({ where: { id: dogEntity.id } });
        }

        await rq({
          method: 'DELETE',
          url: `/upload/files/${file.id}`,
        });

        await rq({
          method: 'POST',
          url: '/upload/actions/bulk-delete',
          body: {
            folderIds: [folder.id],
          },
        });
      }
    });

    test('Does not partially delete a folder when a selected file is referenced', async () => {
      const folder = await createFolder('mixed-delete-folder', null);
      const folderFile = await createAFile(folder.id);
      const referencedFile = await createAFile(null);
      let dogEntity;

      try {
        dogEntity = await strapi.db.query('api::dog.dog').create({
          data: {
            profilePicture: referencedFile.id,
          },
        });

        const res = await rq({
          method: 'POST',
          url: '/upload/actions/bulk-delete',
          body: {
            folderIds: [folder.id],
            fileIds: [referencedFile.id],
          },
        });

        expect(res.statusCode).toBe(400);

        const [folderAfter, folderFileAfter, referencedFileAfter] = await Promise.all([
          rq({ method: 'GET', url: `/upload/folders/${folder.id}` }),
          rq({ method: 'GET', url: `/upload/files/${folderFile.id}` }),
          rq({ method: 'GET', url: `/upload/files/${referencedFile.id}` }),
        ]);

        expect(folderAfter.statusCode).toBe(200);
        expect(folderFileAfter.statusCode).toBe(200);
        expect(referencedFileAfter.statusCode).toBe(200);
      } finally {
        if (dogEntity) {
          await strapi.db.query('api::dog.dog').delete({ where: { id: dogEntity.id } });
        }

        await Promise.all(
          [folderFile.id, referencedFile.id].map((id) =>
            rq({ method: 'DELETE', url: `/upload/files/${id}` })
          )
        );

        await rq({
          method: 'POST',
          url: '/upload/actions/bulk-delete',
          body: { folderIds: [folder.id] },
        });
      }
    });

    test('Deletes a replaced file along with its folder', async () => {
      const folder = await createFolder('folder-with-replaced-file', null);
      const file = await createAFile(folder.id);

      const resReplace = await rq({
        method: 'POST',
        url: `/upload?id=${file.id}`,
        formData: {
          files: fs.createReadStream(path.join(__dirname, '../utils/rec.jpg')),
        },
      });

      // Asserted directly: a failed replace would leave the file at `folder.path`, so the
      // deletion below would still remove it and this test would pass without the fix.
      expect(resReplace.statusCode).toBe(200);
      expect(resReplace.body.folderPath).toBe(folder.path);

      await rq({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: { folderIds: [folder.id] },
      });

      // Deletion selects the folder's files by folderPath. Replacing used to
      // reset that to '/', so the file survived its folder — invisible in the
      // Media Library and never freed from storage.
      const resFiles = await rq({ method: 'GET', url: '/upload/files' });
      const remainingIds = resFiles.body.results.map((f) => f.id);

      expect(remainingIds).not.toContain(file.id);
    });

    test('Can delete only folders', async () => {
      const folder = await createFolder('a random folder', null);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: {
          folderIds: [folder.id],
        },
      });

      expect(res.body.data).toMatchObject({
        files: [],
        folders: [
          {
            id: folder.id,
            name: 'a random folder',
            path: expect.anything(),
            pathId: expect.any(Number),
            createdAt: expect.anything(),
            updatedAt: expect.anything(),
          },
        ],
      });

      const resFolder = await rq({
        method: 'GET',
        url: '/upload/folders',
      });

      const existingfoldersIds = resFolder.body.data.map((f) => f.id);
      expect(existingfoldersIds).toEqual(expect.not.arrayContaining([folder.id]));
    });

    test('Can delete folders without deleting others with similar path', async () => {
      // Ensure the folder algo does not only delete by folders that start with the same path (startswith /1 matches /10 too)

      // Delete all previous folders, so first file path is /1
      await rq
        .get('/upload/folders')
        .then((res) => res.body.data.map((f) => f.id))
        .then((folderIds) => rq.post('/upload/actions/bulk-delete', { body: { folderIds } }));

      // Create folders
      const folder1 = await createFolder('folderToDelete', null);
      for (let i = 0; i < 20; i++) {
        await createFolder(`folderToKeep-${i}`, null);
      }
      // Delete folder1
      await rq.post('/upload/actions/bulk-delete', {
        body: { folderIds: [folder1.id] },
      });

      const folderIds = await rq
        .get('/upload/folders')
        .then((res) => res.body.data.map((f) => f.id));

      // Should include all folders except the one we deleted
      expect(folderIds.length).toBe(20);
      expect(folderIds).toEqual(expect.not.arrayContaining([folder1.id]));
    });
  });

  describe('move', () => {
    test('Can move folders and files into another folder', async () => {
      const folder1 = await createFolder('folder-b-1', null);
      const folder1a = await createFolder('folder-b-1a', folder1.id);
      const folder1b = await createFolder('folder-b-1b', folder1.id);
      const folder1a1 = await createFolder('folder-b-1a1', folder1a.id);
      const file1 = await createAFile(null);
      const file1a = await createAFile(folder1a.id);
      const file1b = await createAFile(folder1b.id);
      const file1a1 = await createAFile(folder1a1.id);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-move',
        body: {
          destinationFolderId: folder1b.id,
          fileIds: [file1a.id],
          folderIds: [folder1a.id],
        },
      });

      expect(res.body.data).toMatchObject({
        files: [
          {
            alternativeText: null,
            caption: null,
            createdAt: expect.anything(),
            ext: '.jpg',
            folderPath: folder1b.path,
            formats: null,
            hash: expect.anything(),
            height: 20,
            id: file1a.id,
            mime: 'image/jpeg',
            name: 'rec.jpg',
            previewUrl: null,
            provider: 'local',
            provider_metadata: null,
            size: 0.27,
            updatedAt: expect.anything(),
            url: expect.anything(),
            width: 20,
          },
        ],
        folders: [
          {
            id: folder1a.id,
            name: 'folder-b-1a',
            path: `${folder1b.path}/${folder1a.pathId}`,
            pathId: expect.any(Number),
            createdAt: expect.anything(),
            updatedAt: expect.anything(),
          },
        ],
      });

      const {
        body: { data: folderResults },
      } = await rq({
        method: 'GET',
        url: '/upload/folders',
        qs: {
          populate: 'parent',
          sort: 'id:asc',
          filters: { id: { $in: [folder1.id, folder1a.id, folder1b.id, folder1a1.id] } },
        },
      });

      expect(folderResults[0]).toMatchObject({ ...folder1, parent: null });
      expect(folderResults[1]).toMatchObject({
        ...folder1a,
        path: `${folder1b.path}/${folder1a.pathId}`,
        parent: { id: folder1b.id },
        updatedAt: expect.anything(),
      });
      expect(folderResults[2]).toMatchObject({ ...folder1b, parent: { id: folder1.id } });
      expect(folderResults[3]).toMatchObject({
        ...folder1a1,
        path: `${folder1b.path}/${folder1a.pathId}/${folder1a1.pathId}`,
        parent: { id: folder1a.id },
      });

      const {
        body: { results: fileResults },
      } = await rq({
        method: 'GET',
        url: '/upload/files',
        qs: {
          pageSize: 100,
          populate: 'folder',
          sort: 'id:asc',
          filters: { id: { $in: [file1.id, file1a.id, file1b.id, file1a1.id] } },
        },
      });

      expect(fileResults[0]).toMatchObject({ ...file1, folder: null });
      expect(fileResults[1]).toMatchObject({
        ...file1a,
        folderPath: folder1b.path,
        folder: { id: folder1b.id },
        updatedAt: expect.anything(),
      });
      expect(fileResults[2]).toMatchObject({ ...file1b, folder: { id: folder1b.id } });
      expect(fileResults[3]).toMatchObject({
        ...file1a1,
        folderPath: `${folder1b.path}/${folder1a.pathId}/${folder1a1.pathId}`,
        folder: { id: folder1a1.id },
      });

      data.folders.push(...folderResults);
      data.files.push(...fileResults);
    });
    test('Can move folders and files to the root level', async () => {
      const folder1 = await createFolder('folder-c-1', null);
      const folder1a = await createFolder('folder-c-1a', folder1.id);
      const folder1a1 = await createFolder('folder-c-1a1', folder1a.id);
      const file1 = await createAFile(null);
      const file1a = await createAFile(folder1a.id);
      const file1a1 = await createAFile(folder1a1.id);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-move',
        body: {
          destinationFolderId: null,
          fileIds: [file1a.id],
          folderIds: [folder1a.id],
        },
      });

      expect(res.body.data).toMatchObject({
        files: [
          {
            alternativeText: null,
            caption: null,
            createdAt: expect.anything(),
            ext: '.jpg',
            folderPath: '/',
            formats: null,
            hash: expect.anything(),
            height: 20,
            id: file1a.id,
            mime: 'image/jpeg',
            name: 'rec.jpg',
            previewUrl: null,
            provider: 'local',
            provider_metadata: null,
            size: 0.27,
            updatedAt: expect.anything(),
            url: expect.anything(),
            width: 20,
          },
        ],
        folders: [
          {
            id: folder1a.id,
            name: 'folder-c-1a',
            path: `/${folder1a.pathId}`,
            pathId: expect.any(Number),
            createdAt: expect.anything(),
            updatedAt: expect.anything(),
          },
        ],
      });

      const {
        body: { data: folderResults },
      } = await rq({
        method: 'GET',
        url: '/upload/folders?populate=parent',
        qs: {
          populate: 'parent',
          sort: 'id:asc',
          filters: { id: { $in: [folder1.id, folder1a.id, folder1a1.id] } },
        },
      });

      expect(folderResults[0]).toMatchObject({ ...folder1, parent: null });
      expect(folderResults[1]).toMatchObject({
        ...folder1a,
        path: `/${folder1a.pathId}`,
        parent: null,
        updatedAt: expect.anything(),
      });
      expect(folderResults[2]).toMatchObject({
        ...folder1a1,
        path: `/${folder1a.pathId}/${folder1a1.pathId}`,
        parent: { id: folder1a.id },
      });

      const {
        body: { results: fileResults },
      } = await rq({
        method: 'GET',
        url: '/upload/files',
        qs: {
          pageSize: 100,
          populate: 'folder',
          sort: 'id:asc',
          filters: { id: { $in: [file1.id, file1a.id, file1a1.id] } },
        },
      });

      expect(fileResults[0]).toMatchObject({ ...file1, folder: null });
      expect(fileResults[1]).toMatchObject({
        ...file1a,
        folderPath: '/',
        folder: null,
        updatedAt: expect.anything(),
      });
      expect(fileResults[2]).toMatchObject({
        ...file1a1,
        folderPath: `/${folder1a.pathId}/${folder1a1.pathId}`,
        folder: { id: folder1a1.id },
      });

      data.folders.push(...folderResults);
      data.files.push(...fileResults);
    });

    test('Can move a folder together with its descendants', async () => {
      const destination = await createFolder('folder-parent-child-destination', null);
      const parent = await createFolder('folder-parent-child-parent', null);
      const child = await createFolder('folder-parent-child-child', parent.id);
      const grandchild = await createFolder('folder-parent-child-grandchild', child.id);
      const childFile = await createAFile(child.id);

      data.folders.push(destination);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-move',
        body: {
          destinationFolderId: destination.id,
          folderIds: [parent.id, child.id],
        },
      });

      expect(res.status).toBe(200);

      const getFolder = async (id) => {
        const { body } = await rq({ method: 'GET', url: `/upload/folders/${id}` });

        return body.data;
      };
      const childPath = `${destination.path}/${child.pathId}`;

      expect((await getFolder(parent.id)).path).toBe(`${destination.path}/${parent.pathId}`);
      expect((await getFolder(child.id)).path).toBe(childPath);
      expect((await getFolder(grandchild.id)).path).toBe(`${childPath}/${grandchild.pathId}`);

      const resFile = await rq({ method: 'GET', url: `/upload/files/${childFile.id}` });

      expect(resFile.body.folderPath).toBe(childPath);

      // The child is not inside the parent any more, so deleting the parent must leave it alone
      const resDelete = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-delete',
        body: { folderIds: [parent.id] },
      });

      expect(resDelete.status).toBe(200);
      expect((await getFolder(child.id)).path).toBe(childPath);

      const resFileAfterDelete = await rq({ method: 'GET', url: `/upload/files/${childFile.id}` });

      expect(resFileAfterDelete.status).toBe(200);
    });

    test('Can move a folder together with its grandchild', async () => {
      const destination = await createFolder('folder-grandchild-destination', null);
      const parent = await createFolder('folder-grandchild-parent', null);
      const child = await createFolder('folder-grandchild-child', parent.id);
      const grandchild = await createFolder('folder-grandchild-grandchild', child.id);
      const childFile = await createAFile(child.id);
      const grandchildFile = await createAFile(grandchild.id);

      data.folders.push(destination);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-move',
        body: {
          destinationFolderId: destination.id,
          folderIds: [parent.id, grandchild.id],
        },
      });

      expect(res.status).toBe(200);

      const getFolder = async (id) => {
        const { body } = await rq({ method: 'GET', url: `/upload/folders/${id}` });

        return body.data;
      };
      const parentPath = `${destination.path}/${parent.pathId}`;
      const grandchildPath = `${destination.path}/${grandchild.pathId}`;

      expect((await getFolder(parent.id)).path).toBe(parentPath);
      expect((await getFolder(child.id)).path).toBe(`${parentPath}/${child.pathId}`);
      expect((await getFolder(grandchild.id)).path).toBe(grandchildPath);

      const resChildFile = await rq({ method: 'GET', url: `/upload/files/${childFile.id}` });
      const resGrandchildFile = await rq({
        method: 'GET',
        url: `/upload/files/${grandchildFile.id}`,
      });

      expect(resChildFile.body.folderPath).toBe(`${parentPath}/${child.pathId}`);
      expect(resGrandchildFile.body.folderPath).toBe(grandchildPath);
    });

    test('Cannot move a folder inside itself (0 level)', async () => {
      const folder1 = await createFolder('folder-d-1', null);
      data.folders.push(folder1);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-move',
        body: {
          destinationFolderId: folder1.id,
          folderIds: [folder1.id],
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe(
        'folders cannot be moved inside themselves or one of its children: folder-d-1'
      );
    });

    test('Cannot move a folder inside itself (1 level)', async () => {
      const folder1 = await createFolder('folder-e-1', null);
      const folder1a = await createFolder('folder-e-1a', folder1.id);
      data.folders.push(folder1, folder1a);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-move',
        body: {
          destinationFolderId: folder1a.id,
          folderIds: [folder1.id],
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe(
        'folders cannot be moved inside themselves or one of its children: folder-e-1'
      );
    });

    test('Cannot move a folder inside itself (2 levels)', async () => {
      const folder1 = await createFolder('folder-f-1', null);
      const folder1a = await createFolder('folder-f-1a', folder1.id);
      const folder1a1 = await createFolder('folder-f-1a1', folder1a.id);
      data.folders.push(folder1, folder1a, folder1a1);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-move',
        body: {
          destinationFolderId: folder1a1.id,
          folderIds: [folder1.id],
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe(
        'folders cannot be moved inside themselves or one of its children: folder-f-1'
      );
    });

    test('Cannot move a folder if it creates a duplicate', async () => {
      const folder1 = await createFolder('folder-g-1', null);
      const folder1a = await createFolder('folder-g-1a', folder1.id);
      const folder2 = await createFolder('folder-g-1a', null);
      data.folders.push(folder1, folder1a, folder2);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-move',
        body: {
          destinationFolderId: folder1.id,
          folderIds: [folder2.id],
        },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('some folders already exists: folder-g-1a');
    });

    test('Cannot move folders with the same name into the same folder', async () => {
      const destination = await createFolder('folder-j-destination', null);
      const parent1 = await createFolder('folder-j-1', null);
      const parent2 = await createFolder('folder-j-2', null);
      const twin1 = await createFolder('folder-j-twin', parent1.id);
      const twin2 = await createFolder('folder-j-twin', parent2.id);
      data.folders.push(destination, parent1, parent2);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-move',
        body: {
          destinationFolderId: destination.id,
          folderIds: [twin1.id, twin2.id],
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('some folders already exists: folder-j-twin');
    });

    test('Cannot move a folder and its child with the same name into the same folder', async () => {
      const destination = await createFolder('folder-k-destination', null);
      const parent = await createFolder('folder-k-same', null);
      const child = await createFolder('folder-k-same', parent.id);
      data.folders.push(destination, parent);

      const res = await rq({
        method: 'POST',
        url: '/upload/actions/bulk-move',
        body: {
          destinationFolderId: destination.id,
          folderIds: [parent.id, child.id],
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('some folders already exists: folder-k-same');
    });

    test('Cannot move files into a folder deleted after the request was validated', async () => {
      const destination = await createFolder('folder-h-1', null);
      const file = await createAFile(null);

      const { res, deleteRes } = await deleteFolderOnceValidated(destination.id, () =>
        rq({
          method: 'POST',
          url: '/upload/actions/bulk-move',
          body: { destinationFolderId: destination.id, fileIds: [file.id] },
        })
      );

      expect(deleteRes.status).toBe(200);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        message: 'destination folder does not exist',
      });

      const { body: fileAfter } = await rq({ method: 'GET', url: `/upload/files/${file.id}` });
      expect(fileAfter).toMatchObject({ folder: null, folderPath: '/' });
    });

    test('Cannot move folders into a folder deleted after the request was validated', async () => {
      const destination = await createFolder('folder-i-1', null);
      const folder = await createFolder('folder-i-2', null);
      data.folders.push(folder);

      const { res, deleteRes } = await deleteFolderOnceValidated(destination.id, () =>
        rq({
          method: 'POST',
          url: '/upload/actions/bulk-move',
          body: { destinationFolderId: destination.id, folderIds: [folder.id] },
        })
      );

      expect(deleteRes.status).toBe(200);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        name: 'ValidationError',
        message: 'destination folder does not exist',
      });

      const { body: folderAfter } = await rq({
        method: 'GET',
        url: `/upload/folders/${folder.id}`,
        qs: { populate: 'parent' },
      });
      expect(folderAfter.data).toMatchObject({ parent: null, path: folder.path });
    });
  });
});
