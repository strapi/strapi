import type { Context } from 'koa';

import adminFileController from '../admin-file';
import { getService } from '../../utils';

import type {
  AIMetadataJob,
  GetLatestAIMetadataJob,
} from '../../../../shared/contracts/ai-metadata-jobs';
import type {
  CreateAIMetadataJob,
  GetAIMetadataPendingCount,
} from '../../../../shared/contracts/files';

jest.mock('../../utils');

const mockGetService = getService as jest.MockedFunction<typeof getService>;

describe('Admin File Controller - find', () => {
  it('leaves the plugins param out of the files query', async () => {
    const pm = {
      isAllowed: true,
      validateQuery: jest.fn(),
      sanitizeQuery: jest.fn((query) => query),
      addPermissionsQueryTo: jest.fn((query) => query),
      sanitizeOutput: jest.fn((data) => data),
    };
    const findPage = jest.fn().mockResolvedValue({ results: [], pagination: {} });

    const services: Record<string, unknown> = {
      upload: { findPage },
      file: { signFileUrls: jest.fn((file) => file) },
    };

    mockGetService.mockImplementation(
      (serviceName: string) => services[serviceName] as ReturnType<typeof getService>
    );
    global.strapi = {
      admin: {
        services: { permission: { createPermissionsManager: jest.fn().mockReturnValue(pm) } },
      },
      features: { future: { isEnabled: () => false } },
    } as unknown as typeof global.strapi;

    await adminFileController.find({
      state: { userAbility: {} },
      query: { page: '1', plugins: { spaces: { space: 'france' } } },
    } as unknown as Context);

    expect(pm.validateQuery).toHaveBeenCalledWith({ page: '1' });
    expect(findPage).toHaveBeenCalledWith({ page: '1', populate: { folder: true } });
  });
});

describe('Admin File Controller - generateAIMetadata', () => {
  let ctx: Partial<Context>;
  let pm: { isAllowed: boolean };
  let mockAiMetadataService: any;

  const call = () => adminFileController.generateAIMetadata(ctx as Context);

  beforeEach(() => {
    jest.clearAllMocks();

    mockAiMetadataService = {
      isEnabled: jest.fn().mockResolvedValue(true),
      generateForFiles: jest.fn().mockResolvedValue([]),
    };

    mockGetService.mockImplementation((serviceName: string) => {
      if (serviceName === 'aiMetadata') return mockAiMetadataService;
      return {};
    });

    pm = { isAllowed: true };

    global.strapi = {
      service: jest.fn().mockReturnValue({
        createPermissionsManager: jest.fn().mockReturnValue(pm),
      }),
      admin: {
        services: {
          permission: {
            createPermissionsManager: jest.fn().mockReturnValue(pm),
          },
        },
      },
      log: { error: jest.fn(), warn: jest.fn() },
    } as any;

    ctx = {
      state: { userAbility: {}, user: { id: 1 } },
      request: { body: { fileIds: [1, 2] } } as any,
      forbidden: jest.fn(),
      badRequest: jest.fn(),
    } as any;
  });

  it('forbids the request when the user cannot update assets', async () => {
    pm.isAllowed = false;

    await call();

    expect(ctx.forbidden).toHaveBeenCalled();
    expect(mockAiMetadataService.generateForFiles).not.toHaveBeenCalled();
  });

  it('rejects a body without fileIds', async () => {
    ctx.request!.body = {};

    await expect(call()).rejects.toThrow();
    expect(mockAiMetadataService.generateForFiles).not.toHaveBeenCalled();
  });

  it('rejects an empty fileIds array', async () => {
    ctx.request!.body = { fileIds: [] };

    await expect(call()).rejects.toThrow();
    expect(mockAiMetadataService.generateForFiles).not.toHaveBeenCalled();
  });

  it('returns a bad request when the AI metadata service is disabled', async () => {
    mockAiMetadataService.isEnabled.mockResolvedValue(false);

    await call();

    expect(ctx.badRequest).toHaveBeenCalledWith('AI Metadata service is not enabled');
    expect(mockAiMetadataService.generateForFiles).not.toHaveBeenCalled();
  });

  it('returns the per-file results from the service', async () => {
    const results = [
      { id: 1, status: 'success' },
      { id: 2, status: 'skipped' },
    ];
    mockAiMetadataService.generateForFiles.mockResolvedValue(results);

    await call();

    expect(mockAiMetadataService.generateForFiles).toHaveBeenCalledWith([1, 2], { id: 1 });
    expect(ctx.body).toEqual({ data: results });
    expect(ctx.badRequest).not.toHaveBeenCalled();
  });
});

describe('Admin File Controller - getLatestAIMetadataJob', () => {
  let ctx: Partial<Context>;
  let mockAiMetadataService: { isEnabled: jest.Mock };
  let mockAiMetadataJobsService: {
    failInterruptedJobs: jest.Mock;
    getLatestActiveJob: jest.Mock;
  };

  const call = () => adminFileController.getLatestAIMetadataJob(ctx as Context);

  beforeEach(() => {
    jest.clearAllMocks();

    mockAiMetadataService = { isEnabled: jest.fn().mockResolvedValue(true) };
    mockAiMetadataJobsService = {
      failInterruptedJobs: jest.fn().mockResolvedValue(undefined),
      getLatestActiveJob: jest.fn().mockResolvedValue(null),
    };

    mockGetService.mockImplementation((serviceName: string) => {
      if (serviceName === 'aiMetadata') return mockAiMetadataService as any;
      if (serviceName === 'aiMetadataJobs') return mockAiMetadataJobsService as any;
      return {} as any;
    });

    ctx = { notFound: jest.fn() } as any;
  });

  it('sends the latest job as the bare response body, whatever its status', async () => {
    const job: AIMetadataJob = {
      id: 3,
      status: 'completed',
      createdAt: '2026-11-09T10:00:00.000Z',
      completedAt: '2026-11-09T10:01:00.000Z',
      heartbeatAtMs: '1793872845000',
    };
    mockAiMetadataJobsService.getLatestActiveJob.mockResolvedValue(job);

    await call();

    // Typed against the contract: fails type checking if the contract wraps the job in `{ data }`
    const expected: GetLatestAIMetadataJob.Response = job;
    expect(ctx.body).toEqual(expected);
    expect(ctx.notFound).not.toHaveBeenCalled();
  });

  it('fails the jobs whose server stopped before reading the latest one', async () => {
    // A single server that crashed mid-job never restarts its sweep: the read settles the job.
    // The order is read after the call: an `expect` inside the mock would land in the
    // controller's catch and could not fail the test.
    await call();

    expect(mockAiMetadataJobsService.failInterruptedJobs).toHaveBeenCalledTimes(1);
    expect(mockAiMetadataJobsService.failInterruptedJobs.mock.invocationCallOrder[0]).toBeLessThan(
      mockAiMetadataJobsService.getLatestActiveJob.mock.invocationCallOrder[0]
    );
    expect(mockAiMetadataJobsService.getLatestActiveJob).toHaveBeenCalledTimes(1);
  });

  it('still sends the latest job when the sweep fails, so the settings page keeps polling', async () => {
    // A lock timeout on the sweep's UPDATE, while reads still work
    const sweepError = new Error('lock wait timeout');
    const log = { error: jest.fn() };
    global.strapi = { log } as any;
    mockAiMetadataJobsService.failInterruptedJobs.mockRejectedValue(sweepError);
    const job: AIMetadataJob = {
      id: 4,
      status: 'processing',
      createdAt: '2026-11-09T10:00:00.000Z',
      completedAt: null,
      heartbeatAtMs: '1793872845000',
    };
    mockAiMetadataJobsService.getLatestActiveJob.mockResolvedValue(job);

    await call();

    expect(ctx.body).toEqual(job);
    // The default log format prints the message but drops other metadata, so the cause goes in it
    expect(log.error).toHaveBeenCalledWith(
      'Could not fail the interrupted AI metadata jobs before reading the latest one',
      { message: 'lock wait timeout', error: sweepError }
    );
  });

  it('returns not found when no job exists', async () => {
    await call();

    expect(ctx.notFound).toHaveBeenCalledWith('No AI metadata job found');
    expect(ctx.body).toBeUndefined();
  });

  it('returns not found when the AI metadata service is disabled', async () => {
    mockAiMetadataService.isEnabled.mockResolvedValue(false);

    await call();

    expect(ctx.notFound).toHaveBeenCalled();
    expect(mockAiMetadataJobsService.failInterruptedJobs).not.toHaveBeenCalled();
    expect(mockAiMetadataJobsService.getLatestActiveJob).not.toHaveBeenCalled();
  });
});

describe('Admin File Controller - getAIMetadataPendingCount', () => {
  let ctx: Partial<Context>;
  let mockAiMetadataService: { isEnabled: jest.Mock; countImagesWithoutMetadata: jest.Mock };

  const call = () => adminFileController.getAIMetadataPendingCount(ctx as Context);

  beforeEach(() => {
    jest.clearAllMocks();

    mockAiMetadataService = {
      isEnabled: jest.fn().mockResolvedValue(true),
      countImagesWithoutMetadata: jest
        .fn()
        .mockResolvedValue({ imagesWithoutMetadataCount: 2, totalImages: 5 }),
    };

    mockGetService.mockImplementation((serviceName: string) => {
      if (serviceName === 'aiMetadata') return mockAiMetadataService as any;
      return {} as any;
    });

    global.strapi = {
      admin: {
        services: {
          permission: {
            createPermissionsManager: jest.fn().mockReturnValue({ isAllowed: true }),
          },
        },
      },
      log: { error: jest.fn() },
    } as any;

    ctx = { state: { userAbility: {} }, forbidden: jest.fn(), badRequest: jest.fn() } as any;
  });

  it('sends the counts as the bare response body', async () => {
    await call();

    // Typed against the contract: fails type checking if the contract wraps the counts in `{ data }`
    const expected: GetAIMetadataPendingCount.Response = {
      imagesWithoutMetadataCount: 2,
      totalImages: 5,
    };
    expect(ctx.body).toEqual(expected);
    expect(ctx.badRequest).not.toHaveBeenCalled();
  });
});

describe('Admin File Controller - createAIMetadataJob', () => {
  let ctx: Partial<Context>;
  let mockAiMetadataService: {
    isEnabled: jest.Mock;
    countImagesWithoutMetadata: jest.Mock;
    processExistingFiles: jest.Mock;
  };
  let mockAiMetadataJobsService: { createJob: jest.Mock };

  const call = () => adminFileController.createAIMetadataJob(ctx as Context);

  beforeEach(() => {
    jest.clearAllMocks();

    mockAiMetadataService = {
      isEnabled: jest.fn().mockResolvedValue(true),
      countImagesWithoutMetadata: jest
        .fn()
        .mockResolvedValue({ imagesWithoutMetadataCount: 2, totalImages: 5 }),
      processExistingFiles: jest.fn().mockResolvedValue(undefined),
    };
    mockAiMetadataJobsService = { createJob: jest.fn().mockResolvedValue(7) };

    mockGetService.mockImplementation((serviceName: string) => {
      if (serviceName === 'aiMetadata') return mockAiMetadataService as any;
      if (serviceName === 'aiMetadataJobs') return mockAiMetadataJobsService as any;
      return {} as any;
    });

    global.strapi = {
      admin: {
        services: {
          permission: {
            createPermissionsManager: jest.fn().mockReturnValue({ isAllowed: true }),
          },
        },
      },
      log: { error: jest.fn() },
    } as any;

    ctx = {
      state: { userAbility: {}, user: { id: 1 } },
      forbidden: jest.fn(),
      badRequest: jest.fn(),
    } as any;
  });

  it('sends the created job as the bare response body', async () => {
    await call();

    // Typed against the contract: fails type checking if the contract wraps the job in `{ data }`
    const expected: CreateAIMetadataJob.Response = { jobId: 7, status: 'pending' };
    expect(ctx.body).toEqual(expected);
    expect(mockAiMetadataService.processExistingFiles).toHaveBeenCalledWith(7, { id: 1 });
  });

  it('sends a zero count as the bare response body when no image misses metadata', async () => {
    mockAiMetadataService.countImagesWithoutMetadata.mockResolvedValue({
      imagesWithoutMetadataCount: 0,
      totalImages: 5,
    });

    await call();

    const expected: CreateAIMetadataJob.Response = {
      count: 0,
      message: 'No images without metadata found',
    };
    expect(ctx.body).toEqual(expected);
    expect(mockAiMetadataJobsService.createJob).not.toHaveBeenCalled();
  });
});

describe('Admin File Controller - find', () => {
  let ctx: Partial<Context>;
  let pm: Record<string, jest.Mock | boolean>;
  let isFutureFlagEnabled: jest.Mock;
  let mockUploadService: { findPage: jest.Mock };
  let mockFileService: { signFileUrls: jest.Mock; getUsedFileIdsSubquery: jest.Mock };

  const usedFileIdsSubquery = { usedFileIds: true };
  const folderScope = { folder: { id: { $null: true } } };

  const call = () => adminFileController.find(ctx as Context);

  beforeEach(() => {
    jest.clearAllMocks();

    mockUploadService = {
      findPage: jest.fn().mockResolvedValue({ results: [], pagination: {} }),
    };
    mockFileService = {
      signFileUrls: jest.fn((file) => file),
      getUsedFileIdsSubquery: jest.fn().mockReturnValue(usedFileIdsSubquery),
    };

    mockGetService.mockImplementation((serviceName: string) => {
      if (serviceName === 'upload') return mockUploadService as any;
      if (serviceName === 'file') return mockFileService as any;
      return {} as any;
    });

    pm = {
      isAllowed: true,
      validateQuery: jest.fn(),
      sanitizeQuery: jest.fn((query) => query),
      addPermissionsQueryTo: jest.fn((query) => query),
      sanitizeOutput: jest.fn((output) => output),
    };

    isFutureFlagEnabled = jest.fn().mockReturnValue(true);

    global.strapi = {
      admin: {
        services: {
          permission: { createPermissionsManager: jest.fn().mockReturnValue(pm) },
        },
      },
      features: { future: { isEnabled: isFutureFlagEnabled } },
    } as any;

    ctx = { state: { userAbility: {} }, query: {} } as any;
  });

  it('leaves isUsed in the query for validation when the future flag is off', async () => {
    isFutureFlagEnabled.mockReturnValue(false);
    ctx.query = { filters: { $and: [folderScope, { isUsed: { $eq: 'true' } }] } } as any;

    await call();

    expect(isFutureFlagEnabled).toHaveBeenCalledWith('unstableMediaLibraryAssetUsage');
    expect(pm.validateQuery).toHaveBeenCalledWith(ctx.query);
    expect(mockFileService.getUsedFileIdsSubquery).not.toHaveBeenCalled();
  });

  it.each([
    ['$eq', '$in'],
    ['$ne', '$notIn'],
  ])(
    'validates the query without isUsed and filters with %s through %s',
    async (operator, dbOperator) => {
      ctx.query = {
        filters: { $and: [folderScope, { isUsed: { [operator]: 'true' } }] },
      } as any;

      await call();

      expect(pm.validateQuery).toHaveBeenCalledWith({ filters: { $and: [folderScope] } });
      expect(mockUploadService.findPage).toHaveBeenCalledWith(
        expect.objectContaining({
          filters: {
            $and: [{ $and: [folderScope] }, { id: { [dbOperator]: usedFileIdsSubquery } }],
          },
        })
      );
    }
  );

  it('does not add a usage filter when the query has no isUsed', async () => {
    ctx.query = { filters: { $and: [folderScope] } } as any;

    await call();

    expect(mockFileService.getUsedFileIdsSubquery).not.toHaveBeenCalled();
    expect(mockUploadService.findPage).toHaveBeenCalledWith(
      expect.objectContaining({ filters: { $and: [folderScope] } })
    );
  });
});

describe('Admin File Controller - findUsageCounts', () => {
  const findUsageCounts = jest.fn();
  const userAbility = {};

  const createContext = (body?: unknown) =>
    ({ state: { userAbility }, request: { body }, notFound: jest.fn() }) as unknown as Context;

  const setFutureFlag = (enabled: boolean) => {
    global.strapi = {
      features: { future: { isEnabled: () => enabled } },
    } as unknown as typeof global.strapi;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetService.mockReturnValue({ findUsageCounts } as unknown as ReturnType<typeof getService>);
    setFutureFlag(true);
  });

  it('returns not found when the future flag is off', async () => {
    setFutureFlag(false);
    const ctx = createContext({ fileIds: [1] });

    await adminFileController.findUsageCounts(ctx);

    expect(ctx.notFound).toHaveBeenCalled();
    expect(findUsageCounts).not.toHaveBeenCalled();
  });

  it('counts the validated selection with the ability of the user', async () => {
    const counts = { data: { files: [], folders: [] } };
    findUsageCounts.mockResolvedValue(counts);
    const ctx = createContext({ fileIds: ['1', 1], folderIds: [4] });

    await adminFileController.findUsageCounts(ctx);

    expect(findUsageCounts).toHaveBeenCalledWith({ fileIds: [1], folderIds: [4], userAbility });
    expect(ctx.body).toBe(counts);
  });

  it('counts an empty selection when there is no body', async () => {
    await adminFileController.findUsageCounts(createContext());

    expect(findUsageCounts).toHaveBeenCalledWith({ fileIds: [], folderIds: [], userAbility });
  });
});
