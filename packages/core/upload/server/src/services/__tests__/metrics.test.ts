import metricsService from '../weekly-metrics';

describe('metrics', () => {
  describe('computeMetrics', () => {
    test.each([
      [[], 0, [0, 0, 0, 0, 0]],
      [
        [
          [1, 1],
          [2, 1],
          [3, 1],
          [4, 1],
        ],
        1,
        [1, 4, 2.5, 4, 1],
      ],
      [
        [
          [1, 1],
          [2, 1],
          [3, 100],
        ],
        4,
        [4, 3, 2.971, 102, 0.058],
      ],
    ])('folders: %s, assets: %s => %s', async (folderLevels, assetsNumber, expectedResults) => {
      const count = jest.fn(() => Promise.resolve(assetsNumber));
      const select = jest.fn();
      const groupBy = jest.fn(async () =>
        folderLevels.map((info) => ({ depth: info[0], occurence: info[1] }))
      );
      const strapi = {
        getModel() {
          return {
            collectionName: () => 'upload_folders',
          };
        },
        db: {
          query() {
            return { count };
          },
          metadata: {
            get: () => ({ attributes: { path: { columnName: 'path' } } }),
          },
          table: () => ({ path: 'path-column' }),
          drizzle() {
            return {
              select(fields: unknown) {
                select(fields);
                return { from: () => ({ groupBy }) };
              },
            };
          },
        },
        plugin() {
          return {
            service() {
              return {
                getSettings: () => Promise.resolve({ aiMetadata: false }),
              };
            },
          };
        },
      } as any;

      const { computeMetrics } = metricsService({ strapi });

      const results = await computeMetrics();
      const [assetNumber, maxDepth, averageDepth, folderNumber, averageDeviationDepth] =
        expectedResults;

      // LENGTH of the path without its digits (REPLACE of each digit by '') is the depth
      const { depth } = select.mock.calls[0][0];
      const parameters = (query: any): unknown[] =>
        query.queryChunks.flatMap((chunk: any) => {
          if (chunk?.queryChunks) {
            return parameters(chunk);
          }
          return typeof chunk === 'object' ? [] : [chunk];
        });
      expect(parameters(depth.sql)).toEqual([
        'path-column',
        '0',
        '',
        '1',
        '',
        '2',
        '',
        '3',
        '',
        '4',
        '',
        '5',
        '',
        '6',
        '',
        '7',
        '',
        '8',
        '',
        '9',
        '',
      ]);
      expect(groupBy).toHaveBeenCalledTimes(1);

      expect(results).toMatchObject({
        assetNumber,
        folderNumber,
        averageDepth: expect.closeTo(averageDepth, 3),
        maxDepth,
        averageDeviationDepth: expect.closeTo(averageDeviationDepth, 3),
      });
    });
  });
});
