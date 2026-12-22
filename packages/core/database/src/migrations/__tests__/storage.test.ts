import { createStorage } from '../storage';

import { Database } from '../..';

describe('createStorage', () => {
  let db: Database;
  let tableName: string;
  let storage: ReturnType<typeof createStorage>;

  beforeEach(() => {
    db = {
      getSchemaConnection: jest.fn().mockReturnValue({
        hasTable: jest.fn().mockResolvedValue(false),
        createTable: jest.fn().mockResolvedValue(undefined),
      }),
      getConnection: jest.fn().mockReturnValue({
        insert: jest.fn().mockReturnValue({
          into: jest.fn().mockResolvedValue(undefined),
        }),
        del: jest.fn().mockReturnValue({
          where: jest.fn().mockResolvedValue(undefined),
        }),
        select: jest.fn().mockReturnValue({
          from: jest.fn().mockReturnValue({
            orderBy: jest.fn().mockResolvedValue([]),
          }),
        }),
      }),
    } as any;

    tableName = 'migrations';
    storage = createStorage({ db, tableName });
  });

  describe('logMigration', () => {
    it('should insert a new migration log', async () => {
      const name = '20220101120000_create_users_table';

      await storage.logMigration({ name });

      expect(db.getConnection().insert).toHaveBeenCalledWith(
        expect.objectContaining({ name, time: expect.any(Date) })
      );
      expect(db.getConnection().insert({}).into).toHaveBeenCalledWith(tableName);
    });
  });

  describe('unlogMigration', () => {
    it('should delete a migration log', async () => {
      const name = '20220101120000_create_users_table';

      await storage.unlogMigration({ name });

      expect(db.getConnection().del).toHaveBeenCalled();
      expect(db.getConnection().del().where).toHaveBeenCalledWith({ name });
    });
  });

  describe('executed', () => {
    it('should create migration table if it does not exist', async () => {
      await storage.executed();

      expect(db.getSchemaConnection().hasTable).toHaveBeenCalledWith(tableName);
      expect(db.getSchemaConnection().createTable).toHaveBeenCalledWith(
        tableName,
        expect.any(Function)
      );
    });

    it('should return an empty array if no migration has been executed', async () => {
      const result = await storage.executed();

      expect(result).toEqual([]);
    });

    it('should recover when concurrent table creation races and the table now exists', async () => {
      const raceError = Object.assign(new Error('relation already exists'), {
        code: '42P07',
      });
      const hasTable = db.getSchemaConnection().hasTable as jest.Mock;
      const createTable = db.getSchemaConnection().createTable as jest.Mock;

      hasTable.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      createTable.mockRejectedValueOnce(raceError);
      (db.getConnection().select().from('').orderBy as jest.Mock).mockResolvedValueOnce([
        { name: '001-concurrent.js' },
      ]);

      await expect(storage.executed()).resolves.toEqual(['001-concurrent.js']);
      expect(hasTable).toHaveBeenCalledTimes(2);
    });

    it('should rethrow table creation error when the table still does not exist', async () => {
      const permError = new Error('permission denied');
      const hasTable = db.getSchemaConnection().hasTable as jest.Mock;
      const createTable = db.getSchemaConnection().createTable as jest.Mock;

      hasTable.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
      createTable.mockRejectedValueOnce(permError);

      await expect(storage.executed()).rejects.toThrow(permError);
    });

    it('should preserve the original table creation error if the fallback hasTable probe fails', async () => {
      const createError = new Error('connection lost during create');
      const probeError = new Error('connection lost during hasTable');
      const hasTable = db.getSchemaConnection().hasTable as jest.Mock;
      const createTable = db.getSchemaConnection().createTable as jest.Mock;

      hasTable.mockResolvedValueOnce(false).mockRejectedValueOnce(probeError);
      createTable.mockRejectedValueOnce(createError);

      await expect(storage.executed()).rejects.toThrow(createError);
    });

    it('should return an array of executed migration names', async () => {
      const logs = [
        { name: '20220101120000_create_users_table' },
        { name: '20220101130000_create_posts_table' },
      ];

      (db.getSchemaConnection().hasTable as jest.Mock).mockResolvedValue(true);
      (db.getConnection().select().from('').orderBy as jest.Mock).mockResolvedValue(logs);

      const result = await storage.executed();

      expect(result).toEqual([
        '20220101120000_create_users_table',
        '20220101130000_create_posts_table',
      ]);
    });
  });
});
