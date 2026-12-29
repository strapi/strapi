'use strict';

/* eslint-env jest */

const updateUserMutation = require('../update-user');
const deleteUserMutation = require('../delete-user');

const nexus = {
  nonNull: (type) => type,
};

const createStrapiMock = () => {
  const update = jest.fn(async (ctx) => {
    ctx.body = { id: ctx.params.id };
  });
  const destroy = jest.fn(async (ctx) => {
    ctx.body = { id: ctx.params.id };
  });

  const findOne = jest.fn(async ({ where }) => (where.documentId === 'doc123' ? { id: 7 } : null));

  const strapi = {
    getModel: jest.fn(() => ({ uid: 'plugin::users-permissions.user' })),
    db: {
      query: jest.fn((uid) => ({ findOne })),
    },
    plugin: jest.fn((name) => {
      if (name === 'graphql') {
        return {
          service: () => ({
            naming: {
              getContentTypeInputName: () => 'UsersPermissionsUserInput',
              getEntityResponseName: () => 'UsersPermissionsUserResponse',
            },
          }),
        };
      }

      if (name === 'users-permissions') {
        return { controller: () => ({ update, destroy }) };
      }

      throw new Error(`Unexpected plugin ${name}`);
    }),
  };

  return { strapi, update, destroy, findOne };
};

const createKoaContext = () => ({
  params: {},
  request: { body: {} },
  body: undefined,
});

describe('updateUsersPermissionsUser mutation', () => {
  it('accepts id or documentId, with data required', () => {
    const { strapi } = createStrapiMock();
    const config = updateUserMutation({ nexus, strapi });

    expect(Object.keys(config.args)).toEqual(['id', 'documentId', 'data']);
  });

  it('keeps passing a numeric id straight to the REST controller', async () => {
    const { strapi, update, findOne } = createStrapiMock();
    const config = updateUserMutation({ nexus, strapi });
    const koaContext = createKoaContext();

    const result = await config.resolve(
      null,
      { id: '7', data: { username: 'User Test' } },
      { koaContext }
    );

    expect(findOne).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(koaContext.params).toEqual({ id: '7' });
    expect(koaContext.request.body).toEqual({ username: 'User Test' });
    expect(result.value).toEqual({ id: '7' });
  });

  it('resolves the documentId to the numeric id for the REST controller', async () => {
    const { strapi, update, findOne } = createStrapiMock();
    const config = updateUserMutation({ nexus, strapi });
    const koaContext = createKoaContext();

    const result = await config.resolve(
      null,
      { documentId: 'doc123', data: { username: 'User Test' } },
      { koaContext }
    );

    expect(strapi.db.query).toHaveBeenCalledWith('plugin::users-permissions.user');
    expect(findOne).toHaveBeenCalledWith({
      where: { documentId: 'doc123' },
      select: ['id'],
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(koaContext.params).toEqual({ id: 7 });
    expect(koaContext.request.body).toEqual({ username: 'User Test' });
    expect(result.value).toEqual({ id: 7 });
    expect(result.info.args.documentId).toBe('doc123');
  });

  it('prefers documentId when both id and documentId are provided', async () => {
    const { strapi, update } = createStrapiMock();
    const config = updateUserMutation({ nexus, strapi });
    const koaContext = createKoaContext();

    await config.resolve(
      null,
      { id: '999', documentId: 'doc123', data: { username: 'x' } },
      { koaContext }
    );

    expect(update).toHaveBeenCalledTimes(1);
    expect(koaContext.params).toEqual({ id: 7 });
  });

  it('falls back to the raw value for an unknown documentId', async () => {
    const { strapi, update } = createStrapiMock();
    const config = updateUserMutation({ nexus, strapi });
    const koaContext = createKoaContext();

    await config.resolve(null, { documentId: 'unknown', data: { username: 'x' } }, { koaContext });

    expect(update).toHaveBeenCalledTimes(1);
    expect(koaContext.params).toEqual({ id: 'unknown' });
  });

  it('throws when neither id nor documentId is provided', async () => {
    const { strapi, update } = createStrapiMock();
    const config = updateUserMutation({ nexus, strapi });
    const koaContext = createKoaContext();

    await expect(
      config.resolve(null, { data: { username: 'x' } }, { koaContext })
    ).rejects.toThrow('Either id or documentId must be provided');

    expect(update).not.toHaveBeenCalled();
  });
});

describe('deleteUsersPermissionsUser mutation', () => {
  it('accepts id or documentId', () => {
    const { strapi } = createStrapiMock();
    const config = deleteUserMutation({ nexus, strapi });

    expect(Object.keys(config.args)).toEqual(['id', 'documentId']);
  });

  it('keeps passing a numeric id straight to the REST controller', async () => {
    const { strapi, destroy, findOne } = createStrapiMock();
    const config = deleteUserMutation({ nexus, strapi });
    const koaContext = createKoaContext();

    const result = await config.resolve(null, { id: '7' }, { koaContext });

    expect(findOne).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(koaContext.params).toEqual({ id: '7' });
    expect(result.value).toEqual({ id: '7' });
  });

  it('resolves the documentId to the numeric id for the REST controller', async () => {
    const { strapi, destroy, findOne } = createStrapiMock();
    const config = deleteUserMutation({ nexus, strapi });
    const koaContext = createKoaContext();

    const result = await config.resolve(null, { documentId: 'doc123' }, { koaContext });

    expect(strapi.db.query).toHaveBeenCalledWith('plugin::users-permissions.user');
    expect(findOne).toHaveBeenCalledWith({
      where: { documentId: 'doc123' },
      select: ['id'],
    });
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(koaContext.params).toEqual({ id: 7 });
    expect(result.value).toEqual({ id: 7 });
  });

  it('prefers documentId when both id and documentId are provided', async () => {
    const { strapi, destroy } = createStrapiMock();
    const config = deleteUserMutation({ nexus, strapi });
    const koaContext = createKoaContext();

    await config.resolve(null, { id: '999', documentId: 'doc123' }, { koaContext });

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(koaContext.params).toEqual({ id: 7 });
  });

  it('falls back to the raw value for an unknown documentId', async () => {
    const { strapi, destroy } = createStrapiMock();
    const config = deleteUserMutation({ nexus, strapi });
    const koaContext = createKoaContext();

    await config.resolve(null, { documentId: 'unknown' }, { koaContext });

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(koaContext.params).toEqual({ id: 'unknown' });
  });

  it('throws when neither id nor documentId is provided', async () => {
    const { strapi, destroy } = createStrapiMock();
    const config = deleteUserMutation({ nexus, strapi });
    const koaContext = createKoaContext();

    await expect(config.resolve(null, {}, { koaContext })).rejects.toThrow(
      'Either id or documentId must be provided'
    );

    expect(destroy).not.toHaveBeenCalled();
  });
});
