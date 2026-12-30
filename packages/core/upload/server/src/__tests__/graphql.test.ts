import { installGraphqlExtension } from '../graphql';

type Resolver = (
  parent: unknown,
  args: Record<string, unknown>,
  context?: object
) => Promise<unknown>;

const file = { id: 7, documentId: 'qovkpekciob2wt8qyd51mg8k', name: 'image.jpg' };

describe('Upload GraphQL extension', () => {
  let mockDbFindOne: jest.Mock;
  let mockUploadService: {
    findOne: jest.Mock;
    updateFileInfo: jest.Mock;
    remove: jest.Mock;
    getNamePaths: jest.Mock;
  };
  let resolvers: Record<string, Resolver>;
  let isActive: jest.Mock;
  let isFolderCRUDEnabled: boolean;
  let model: { uid: string; attributes?: Record<string, { private?: boolean }> };
  let types: Array<{ name?: string; type?: string }>;
  let resolversConfig: Record<string, { middlewares?: Array<(...args: any[]) => unknown> }>;

  const install = () => {
    mockDbFindOne = jest.fn();
    mockUploadService = {
      findOne: jest.fn(),
      updateFileInfo: jest.fn(),
      remove: jest.fn(),
      getNamePaths: jest.fn(),
    };
    resolvers = {};
    isActive = jest.fn().mockReturnValue(false);

    const nexus = {
      inputObjectType: jest.fn((config) => config),
      nonNull: jest.fn((type) => type),
      extendType: jest.fn((config) => {
        const register = (name: string, { resolve }: { resolve: Resolver }) => {
          resolvers[name] = resolve;
        };
        config.definition({ field: register, string: register });
        return config;
      }),
    };

    const graphqlServices: Record<string, unknown> = {
      extension: {
        shadowCRUD: () => ({
          isEnabled: () => isFolderCRUDEnabled,
          disableMutations: jest.fn(),
          field: () => ({ disable: jest.fn(), disableOutput: jest.fn() }),
        }),
        use(
          register: (ctx: { nexus: unknown }) => {
            types: typeof types;
            resolversConfig: typeof resolversConfig;
          }
        ) {
          ({ types, resolversConfig } = register({ nexus }));
        },
      },
      utils: { naming: { getTypeName: () => 'UploadFile' } },
    };

    const strapi = {
      contentAPI: { permissions: { checker: { isActive } } },
      getModel: jest.fn(() => model),
      db: { query: jest.fn().mockReturnValue({ findOne: mockDbFindOne }) },
      plugin(name: string) {
        if (name === 'graphql') {
          return {
            service: (serviceName: string) => graphqlServices[serviceName],
            config: () => true,
          };
        }
        return { service: () => mockUploadService };
      },
    };

    installGraphqlExtension({ strapi: strapi as any });
  };

  beforeEach(() => {
    isFolderCRUDEnabled = true;
    model = { uid: 'plugin::upload.file' };
    install();
  });

  describe('updateUploadFile', () => {
    const info = { name: 'new name' };

    it('passes a numeric id straight to the service without a documentId lookup', async () => {
      mockUploadService.updateFileInfo.mockResolvedValue(file);

      const result = await resolvers.updateUploadFile(null, { id: '7', info });

      expect(mockDbFindOne).not.toHaveBeenCalled();
      expect(mockUploadService.updateFileInfo).toHaveBeenCalledWith('7', info);
      expect(result).toEqual(file);
    });

    it('resolves a documentId to the numeric id', async () => {
      mockDbFindOne.mockResolvedValue({ id: file.id });
      mockUploadService.updateFileInfo.mockResolvedValue(file);

      const result = await resolvers.updateUploadFile(null, { id: file.documentId, info });

      expect(mockDbFindOne).toHaveBeenCalledWith({
        where: { documentId: file.documentId },
        select: ['id'],
      });
      expect(mockUploadService.updateFileInfo).toHaveBeenCalledWith(file.id, info);
      expect(result).toEqual(file);
    });

    it('throws NotFoundError for an unknown documentId', async () => {
      mockDbFindOne.mockResolvedValue(null);

      await expect(
        resolvers.updateUploadFile(null, { id: 'unknowndocumentid0000000', info })
      ).rejects.toMatchObject({ name: 'NotFoundError' });
      expect(mockUploadService.updateFileInfo).not.toHaveBeenCalled();
    });
  });

  describe('deleteUploadFile', () => {
    it('passes a numeric id straight to the service without a documentId lookup', async () => {
      mockUploadService.findOne.mockResolvedValue(file);
      mockUploadService.remove.mockResolvedValue(file);

      const result = await resolvers.deleteUploadFile(null, { id: '7' });

      expect(mockDbFindOne).not.toHaveBeenCalled();
      expect(mockUploadService.findOne).toHaveBeenCalledWith('7');
      expect(mockUploadService.remove).toHaveBeenCalledWith(file);
      expect(result).toEqual(file);
    });

    it('resolves a documentId to the numeric id and removes the file', async () => {
      mockDbFindOne.mockResolvedValue({ id: file.id });
      mockUploadService.findOne.mockResolvedValue(file);
      mockUploadService.remove.mockResolvedValue(file);

      const result = await resolvers.deleteUploadFile(null, { id: file.documentId });

      expect(mockDbFindOne).toHaveBeenCalledWith({
        where: { documentId: file.documentId },
        select: ['id'],
      });
      expect(mockUploadService.findOne).toHaveBeenCalledWith(file.id);
      expect(mockUploadService.remove).toHaveBeenCalledWith(file);
      expect(result).toEqual(file);
    });

    it('returns null for an unknown documentId and removes nothing', async () => {
      mockDbFindOne.mockResolvedValue(null);

      const result = await resolvers.deleteUploadFile(null, { id: 'unknowndocumentid0000000' });

      expect(result).toBeNull();
      expect(mockUploadService.findOne).not.toHaveBeenCalled();
      expect(mockUploadService.remove).not.toHaveBeenCalled();
    });

    it('returns null for an unknown numeric id', async () => {
      mockUploadService.findOne.mockResolvedValue(null);

      const result = await resolvers.deleteUploadFile(null, { id: '404' });

      expect(result).toBeNull();
      expect(mockUploadService.remove).not.toHaveBeenCalled();
    });
  });

  describe('a caller whose permissions carry data rules (end-users)', () => {
    const context = {
      state: { auth: { strategy: 'end-users', credentials: { documentId: 'u' } } },
    };

    beforeEach(() => {
      isActive.mockReturnValue(true);
    });

    it('refuses updateUploadFile and changes nothing', async () => {
      await expect(
        resolvers.updateUploadFile(null, { id: '7', info: { name: 'x' } }, context)
      ).rejects.toMatchObject({ name: 'ForbiddenError' });

      expect(isActive).toHaveBeenCalledWith(context.state.auth);
      expect(mockDbFindOne).not.toHaveBeenCalled();
      expect(mockUploadService.updateFileInfo).not.toHaveBeenCalled();
    });

    it('refuses deleteUploadFile and removes nothing', async () => {
      await expect(resolvers.deleteUploadFile(null, { id: '7' }, context)).rejects.toMatchObject({
        name: 'ForbiddenError',
      });

      expect(mockUploadService.findOne).not.toHaveBeenCalled();
      expect(mockUploadService.remove).not.toHaveBeenCalled();
    });
  });

  describe('the file queries of a caller whose permissions carry data rules', () => {
    const queries = ['Query.uploadFiles', 'Query.uploadFiles_connection', 'Query.uploadFile'];

    it.each(queries)('refuses %s before it resolves anything', async (name) => {
      const context = {
        state: { auth: { strategy: 'end-users', credentials: { documentId: 'u' } } },
      };
      const resolve = jest.fn();
      const [middleware] = resolversConfig[name].middlewares!;

      isActive.mockReturnValue(true);

      await expect(middleware(resolve, null, {}, context, {})).rejects.toMatchObject({
        name: 'ForbiddenError',
      });
      expect(resolve).not.toHaveBeenCalled();
    });

    it.each(queries)(
      'leaves %s to a request with no credentials (the Public role)',
      async (name) => {
        const context = { state: { auth: { strategy: 'end-users', credentials: null } } };
        const resolve = jest.fn().mockResolvedValue([file]);
        const [middleware] = resolversConfig[name].middlewares!;

        isActive.mockReturnValue(true);

        await expect(middleware(resolve, null, {}, context, {})).resolves.toEqual([file]);
      }
    );

    it.each(queries)('leaves %s to every other caller', async (name) => {
      const context = { state: { auth: { strategy: 'api-token' } } };
      const resolve = jest.fn().mockResolvedValue([file]);
      const [middleware] = resolversConfig[name].middlewares!;

      await expect(middleware(resolve, null, {}, context, {})).resolves.toEqual([file]);
    });
  });

  describe('every other caller (API token, Users & Permissions, admin)', () => {
    const context = { state: { auth: { strategy: 'api-token' } } };

    it('still updates a file by id', async () => {
      mockUploadService.updateFileInfo.mockResolvedValue(file);

      await resolvers.updateUploadFile(null, { id: '7', info: { name: 'x' } }, context);

      expect(isActive).toHaveBeenCalledWith(context.state.auth);
      expect(mockUploadService.updateFileInfo).toHaveBeenCalledWith('7', { name: 'x' });
    });

    it('still deletes a file by id', async () => {
      mockUploadService.findOne.mockResolvedValue(file);
      mockUploadService.remove.mockResolvedValue(file);

      await resolvers.deleteUploadFile(null, { id: '7' }, context);

      expect(mockUploadService.remove).toHaveBeenCalledWith(file);
    });
  });

  describe('UploadFolder.namePath', () => {
    it('loads the name paths of one request in a single batch', async () => {
      mockUploadService.getNamePaths.mockResolvedValue({
        '/1': '/Clients',
        '/1/2': '/Clients/Acme',
      });
      const context = {};

      const namePaths = await Promise.all([
        resolvers.namePath({ path: '/1' }, {}, context),
        resolvers.namePath({ path: '/1/2' }, {}, context),
      ]);

      expect(namePaths).toEqual(['/Clients', '/Clients/Acme']);
      expect(mockUploadService.getNamePaths).toHaveBeenCalledTimes(1);
      expect(mockUploadService.getNamePaths).toHaveBeenCalledWith(['/1', '/1/2']);
    });

    it('returns null for a folder without a path', async () => {
      expect(await resolvers.namePath({ path: null }, {}, {})).toBeNull();
      expect(mockUploadService.getNamePaths).not.toHaveBeenCalled();
    });

    it('leaves the folder type alone when its shadow CRUD is disabled', () => {
      isFolderCRUDEnabled = false;
      install();

      expect(types.map((type) => type.type ?? type.name)).toEqual(['FileInfoInput', 'Mutation']);
    });

    it('is not added when the folder name is private', () => {
      model = { uid: 'plugin::upload.folder', attributes: { name: { private: true } } };
      install();

      expect(types.map((type) => type.type ?? type.name)).toEqual(['FileInfoInput', 'Mutation']);
    });
  });
});
