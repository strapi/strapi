import {
  withDefaultPagination,
  transformPagedPaginationInfo,
  transformOffsetPaginationInfo,
} from '../pagination';

const defaultLimit = 20;
const defaults = {
  offset: { limit: defaultLimit },
  page: { pageSize: defaultLimit },
};

describe('Pagination util', () => {
  test('Does not change query arguments or defaults across calls', () => {
    const filters = { title: { $eq: 'example' } };
    const query = { page: 2, pageSize: 5, filters };
    const customDefaults = { page: { pageSize: 20 }, offset: { limit: 30 } };

    const result = withDefaultPagination(query, { defaults: customDefaults });

    expect(result).toEqual({ start: 5, limit: 5, filters });
    expect(query).toEqual({ page: 2, pageSize: 5, filters });
    expect(customDefaults).toEqual({ page: { pageSize: 20 }, offset: { limit: 30 } });
    expect(withDefaultPagination({})).toEqual({ start: 0, limit: 10 });
  });

  describe('With maxLimit set', () => {
    const maxLimit = 50;

    test('Uses default limit', () => {
      const pagination = {};
      const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

      expect(defaultPagination).toEqual({
        start: 0,
        limit: defaultLimit,
      });
    });

    describe('Paged pagination', () => {
      test('Uses specified pageSize', () => {
        const pagination = { pageSize: 5 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: pagination.pageSize,
        });
      });

      test('Uses default pageSize when only page is provided', () => {
        const pagination = { page: 2 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: defaultLimit, // (page - 1) * defaultLimit
          limit: defaultLimit,
        });
      });

      test('Uses default pageSize when pageSize is null', () => {
        const pagination = { page: 2, pageSize: null };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: defaultLimit,
          limit: defaultLimit,
        });
      });

      test('Uses the capped default pageSize to calculate the page offset', () => {
        const pagination = { page: 2 };
        const defaultPagination = withDefaultPagination(pagination, {
          defaults: {
            page: { pageSize: 3 },
          },
          maxLimit: 2,
        });

        expect(defaultPagination).toEqual({
          start: 2,
          limit: 2,
        });
      });

      test('Uses maxLimit as pageSize', () => {
        const pagination = { pageSize: 999 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: maxLimit,
        });
      });

      test('Uses 1 as pageSize', () => {
        const pagination = { pageSize: 0 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 1,
        });
      });

      test('Uses 1 as pageSize', () => {
        const pagination = { pageSize: -1 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 1,
        });
      });

      test('Uses 1 as pageSize', () => {
        const pagination = { pageSize: -2 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 1,
        });
      });
    });

    describe('Offset pagination', () => {
      test('Uses specified limit', () => {
        const pagination = { limit: 5 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: pagination.limit,
        });
      });

      test('Uses maxLimit as limit', () => {
        const pagination = { limit: 999 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: maxLimit,
        });
      });

      test('Uses 1 as limit', () => {
        const pagination = { limit: 0 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 1,
        });
      });

      test('Uses maxLimit as limit', () => {
        const pagination = { limit: -1 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: maxLimit,
        });
      });

      test('Uses maxLimit as limit when limit is the query string -1', () => {
        // Query strings reach this util unparsed, e.g. `?pagination[limit]=-1`
        const pagination = { limit: '-1' } as unknown as { limit: number };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: maxLimit,
        });
      });

      test('Uses 1 as limit', () => {
        const pagination = { limit: -2 };
        const defaultPagination = withDefaultPagination(pagination, { defaults, maxLimit });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 1,
        });
      });
    });
  });

  describe('With maxLimit undefined', () => {
    test('Uses default limit', () => {
      const pagination = {};
      const defaultPagination = withDefaultPagination(pagination, { defaults });

      expect(defaultPagination).toEqual({
        start: 0,
        limit: defaultLimit,
      });
    });

    describe('Paged pagination', () => {
      test('Uses specified pageSize', () => {
        const pagination = { pageSize: 5 };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: pagination.pageSize,
        });
      });

      test('Uses specified pageSize', () => {
        const pagination = { pageSize: 999 };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: pagination.pageSize,
        });
      });

      test('Uses 1 as pageSize', () => {
        const pagination = { pageSize: 0 };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 1,
        });
      });

      test('Uses 1 as pageSize', () => {
        const pagination = { pageSize: -1 };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 1,
        });
      });

      test('Uses 1 as pageSize', () => {
        const pagination = { pageSize: -2 };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 1,
        });
      });
    });

    describe('Offset pagination', () => {
      test('Uses specified limit', () => {
        const pagination = { limit: 5 };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: pagination.limit,
        });
      });

      test('Uses apecified limit', () => {
        const pagination = { limit: 999 };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 999,
        });
      });

      test('Uses 1 as limit', () => {
        const pagination = { limit: 0 };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 1,
        });
      });

      test('Uses -1 as limit', () => {
        const pagination = { limit: -1 };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: -1,
        });
      });

      test('Uses -1 as limit when limit is the query string -1', () => {
        // Query strings reach this util unparsed, e.g. `?pagination[limit]=-1`
        const pagination = { limit: '-1' } as unknown as { limit: number };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: -1,
        });
      });

      test('Uses 1 as limit', () => {
        const pagination = { limit: -2 };
        const defaultPagination = withDefaultPagination(pagination, { defaults });

        expect(defaultPagination).toEqual({
          start: 0,
          limit: 1,
        });
      });
    });
  });
});

describe('Paged pagination info util', () => {
  test('Transforms page and pageSize to pagination info', () => {
    const total = 100;
    const paginationInfo = transformPagedPaginationInfo({ page: 2, pageSize: 10 }, total);

    expect(paginationInfo).toEqual({
      page: 2,
      pageSize: 10,
      pageCount: 10,
      total,
    });
  });

  test('Transforms page to pagination info', () => {
    const total = 100;
    const paginationInfo = transformPagedPaginationInfo({ page: 2 }, total);

    expect(paginationInfo).toEqual({
      page: 2,
      pageSize: total, // Applies total as pageSize
      pageCount: 1,
      total,
    });
  });

  test('Transforms start and limit to pagination info', () => {
    const total = 100;
    const paginationInfo = transformPagedPaginationInfo({ start: 10, limit: 10 }, total);

    expect(paginationInfo).toEqual({
      page: 2,
      pageSize: 10,
      pageCount: 10,
      total,
    });
  });

  test('Transforms start to pagination info', () => {
    const total = 100;
    const paginationInfo = transformPagedPaginationInfo({ start: 10 }, total);

    expect(paginationInfo).toEqual({
      page: 1,
      pageSize: total, // Applies total as pageSize
      pageCount: 1,
      total,
    });
  });

  test.each([-1, 0])('Transforms start with a limit of %s to a single page', (limit) => {
    const total = 100;
    const paginationInfo = transformPagedPaginationInfo({ start: 10, limit }, total);

    expect(paginationInfo).toEqual({
      page: 1,
      pageSize: total,
      pageCount: 1,
      total,
    });
  });

  test('Transforms start with an unlimited limit and no results to an empty page', () => {
    const paginationInfo = transformPagedPaginationInfo({ start: 0, limit: -1 }, 0);

    expect(paginationInfo).toEqual({
      page: 1,
      pageSize: 0,
      pageCount: 0,
      total: 0,
    });
  });
});

describe('Offset pagination info util', () => {
  // Instead of page/pageSize/pageCount, it uses start/limit
  test('Transforms page and pageSize to pagination info', () => {
    const total = 100;
    const paginationInfo = transformOffsetPaginationInfo({ page: 2, pageSize: 10 }, total);

    expect(paginationInfo).toEqual({
      start: 10,
      limit: 10,
      total,
    });
  });

  test('Transforms page to pagination info', () => {
    const total = 100;
    const paginationInfo = transformOffsetPaginationInfo({ page: 2 }, total);

    expect(paginationInfo).toEqual({
      start: 100,
      limit: total, // Applies total as limit
      total,
    });
  });

  test('Transforms start and limit to pagination info', () => {
    const total = 100;
    const paginationInfo = transformOffsetPaginationInfo({ start: 10, limit: 10 }, total);

    expect(paginationInfo).toEqual({
      start: 10,
      limit: 10,
      total,
    });
  });

  test('Transforms start to pagination info', () => {
    const total = 100;
    const paginationInfo = transformOffsetPaginationInfo({ start: 10 }, total);

    expect(paginationInfo).toEqual({
      start: 10,
      limit: total, // Applies total as limit
      total,
    });
  });
});
