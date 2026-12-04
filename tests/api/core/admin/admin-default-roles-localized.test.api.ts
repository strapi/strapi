'use strict';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import type { Core } from '@strapi/types';

const { selectRows, insertRows, deleteRows } = require('../../utils/table-rows');

const CREATE = 'plugin::content-manager.explorer.create';
const READ = 'plugin::content-manager.explorer.read';
const UPDATE = 'plugin::content-manager.explorer.update';
const DELETE = 'plugin::content-manager.explorer.delete';
const PUBLISH = 'plugin::content-manager.explorer.publish';
const ARTICLE = 'api::default-role-article.default-role-article';

type StoredPermission = { action: string; properties: { locales?: unknown } };

/**
 * Starts Strapi and records the warnings the boot logs, from the register phase on.
 */
const startStrapi = async (warnings: string[] = []) =>
  createStrapiInstance({
    async register({ strapi }: { strapi: Core.Strapi }) {
      const warn = strapi.log.warn.bind(strapi.log);

      strapi.log.warn = ((message: unknown, ...rest: unknown[]) => {
        warnings.push(String(message));

        return warn(message as string, ...(rest as []));
      }) as typeof strapi.log.warn;
    },
  });

type Row = Record<string, unknown>;

type RolesSnapshot = {
  roles: Row[];
  permissions: Row[];
  permissionRoleLinks: Row[];
  userRoleLinks: Row[];
};

type JoinTableAttribute = { joinTable: { name: string; joinColumn: { name: string } } };

const isJoinTableAttribute = (attribute: unknown): attribute is JoinTableAttribute =>
  typeof attribute === 'object' &&
  attribute !== null &&
  'joinTable' in attribute &&
  typeof attribute.joinTable === 'object' &&
  attribute.joinTable !== null;

const getJoinTable = (strapi: Core.Strapi, uid: string, attributeName: string) => {
  const attribute: unknown = strapi.db.metadata.get(uid).attributes[attributeName];

  if (isJoinTableAttribute(attribute) === false) {
    throw new Error(`${uid}.${attributeName} has no join table`);
  }

  return attribute.joinTable;
};

/**
 * The tables that hold the admin roles, their permissions and their users
 */
const getRoleTables = (strapi: Core.Strapi) => {
  const { metadata } = strapi.db;
  const permissionRole = getJoinTable(strapi, 'admin::permission', 'role');
  const userRoles = getJoinTable(strapi, 'admin::user', 'roles');

  return {
    roles: metadata.get('admin::role').tableName,
    permissions: metadata.get('admin::permission').tableName,
    permissionRoleLinks: permissionRole.name,
    permissionColumn: permissionRole.joinColumn.name,
    userRoleLinks: userRoles.name,
  };
};

const findRolePermissionIds = async (strapi: Core.Strapi) => {
  const tables = getRoleTables(strapi);
  const links: Row[] = await selectRows(strapi.db, tables.permissionRoleLinks);

  return links.map((link) => link[tables.permissionColumn] as number);
};

/**
 * Deletes every admin role and its permissions, so the next boot seeds the default roles as a
 * first boot on a fresh database does. The admin users keep existing.
 */
const deleteAllRoles = async (strapi: Core.Strapi) => {
  const tables = getRoleTables(strapi);
  const permissionIds = await findRolePermissionIds(strapi);

  await deleteRows(strapi.db, tables.permissionRoleLinks);
  await deleteRows(strapi.db, tables.userRoleLinks);
  await deleteRows(strapi.db, tables.permissions, { id: permissionIds });
  await deleteRows(strapi.db, tables.roles);
};

/**
 * Other test files read the roles by id (e.g. the Super Admin role is id 1), so the test puts
 * back the exact rows it deleted.
 */
const snapshotRoles = async (strapi: Core.Strapi): Promise<RolesSnapshot> => {
  const tables = getRoleTables(strapi);
  return {
    roles: await selectRows(strapi.db, tables.roles),
    permissions: await selectRows(strapi.db, tables.permissions, {
      id: await findRolePermissionIds(strapi),
    }),
    permissionRoleLinks: await selectRows(strapi.db, tables.permissionRoleLinks),
    userRoleLinks: await selectRows(strapi.db, tables.userRoleLinks),
  };
};

// Postgres and MySQL read JSON columns as objects: write them back as JSON text
const toInsertableRow = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      value !== null && typeof value === 'object' && !(value instanceof Date)
        ? JSON.stringify(value)
        : value,
    ])
  );

const restoreRoles = async (strapi: Core.Strapi, snapshot: RolesSnapshot) => {
  const tables = getRoleTables(strapi);

  await deleteAllRoles(strapi);

  const insert = async (table: string, rows: Row[]) => {
    const insertable = rows.map(toInsertableRow);
    for (let i = 0; i < insertable.length; i += 100) {
      await insertRows(strapi.db, table, insertable.slice(i, i + 100));
    }
  };

  await insert(tables.roles, snapshot.roles);
  await insert(tables.permissions, snapshot.permissions);
  await insert(tables.permissionRoleLinks, snapshot.permissionRoleLinks);
  await insert(tables.userRoleLinks, snapshot.userRoleLinks);
};

const findRolePermissions = async (strapi: Core.Strapi, code: string) =>
  (await strapi.db.query('admin::permission').findMany({
    where: { subject: ARTICLE, role: { code } },
    orderBy: { id: 'asc' },
  })) as StoredPermission[];

describe('Default roles seeded at first boot, with a localized draft & publish content type', () => {
  const builder = createTestBuilder();
  // `undefined` while no instance runs, so the cleanup never uses a destroyed one
  let strapi: Core.Strapi | undefined;
  const warnings: string[] = [];
  let defaultLocale: string;
  let rolesSnapshot: RolesSnapshot;

  beforeAll(async () => {
    await builder
      .addContentType({
        singularName: 'default-role-article',
        pluralName: 'default-role-articles',
        displayName: 'DefaultRoleArticle',
        draftAndPublish: true,
        pluginOptions: { i18n: { localized: true } },
        attributes: {
          title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
        },
      })
      .build();

    const instance = await startStrapi();
    strapi = instance;
    rolesSnapshot = await snapshotRoles(instance);
    await deleteAllRoles(instance);
    await instance.destroy();
    strapi = undefined;

    const firstBoot = await startStrapi(warnings);
    strapi = firstBoot;
    defaultLocale = await firstBoot.plugin('i18n').service('locales').getDefaultLocale();
  });

  afterAll(async () => {
    try {
      if (rolesSnapshot !== undefined) {
        // When the first boot failed, put the roles back through a new instance
        const instance = strapi ?? (await startStrapi());
        strapi = instance;
        await restoreRoles(instance, rolesSnapshot);
      }
    } finally {
      await strapi?.destroy();
      await builder.cleanup();
    }
  });

  const getStrapi = () => {
    if (strapi === undefined) {
      throw new Error('Strapi is not running');
    }

    return strapi;
  };

  test('The first boot removes none of the permissions it seeded', () => {
    expect(warnings.filter((message) => message.includes('stored admin permission'))).toEqual([]);
  });

  test('The Editor gets every content-manager action on the default locale', async () => {
    const permissions = await findRolePermissions(getStrapi(), 'strapi-editor');

    expect(permissions.map(({ action }) => action)).toEqual([
      CREATE,
      READ,
      UPDATE,
      DELETE,
      PUBLISH,
    ]);
    permissions.forEach(({ properties }) => {
      expect(properties.locales).toEqual([defaultLocale]);
    });
  });

  test('The Author gets every content-manager action but publish on the default locale', async () => {
    const permissions = await findRolePermissions(getStrapi(), 'strapi-author');

    expect(permissions.map(({ action }) => action)).toEqual([CREATE, READ, UPDATE, DELETE]);
    permissions.forEach(({ properties }) => {
      expect(properties.locales).toEqual([defaultLocale]);
    });
  });
});
