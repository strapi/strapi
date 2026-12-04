import { sql } from '@strapi/database';

import metricsService from '../weekly-metrics';

/**
 * Renders a Drizzle `sql` object with `"identifier"` names and `?` placeholders, and collects
 * the bound values.
 */
const render = (query: unknown) => {
  const params: unknown[] = [];

  const walk = (chunk: unknown): string => {
    if (chunk !== null && typeof chunk === 'object') {
      if ('queryChunks' in chunk && Array.isArray(chunk.queryChunks)) {
        return chunk.queryChunks.map(walk).join('');
      }
      if ('value' in chunk && Array.isArray(chunk.value)) {
        return chunk.value.join('');
      }
      if ('value' in chunk && typeof chunk.value === 'string') {
        return `"${chunk.value}"`;
      }
    }
    params.push(chunk);
    return '?';
  };

  return { text: walk(query), params };
};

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
      const execute = jest.fn(async () => ({
        rows: folderLevels.map((info) => ({ depth: info[0], occurence: info[1] })),
        affectedRows: 0,
      }));
      const strapi = {
        getModel() {
          return {
            collectionName: 'upload_folders',
          };
        },
        db: {
          execute,
          table: (name: string) => sql`${sql.identifier(name)}`,
          query() {
            return { count };
          },
          metadata: {
            get: () => ({
              tableName: 'upload_folders',
              attributes: { path: { columnName: 'path' } },
            }),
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

      expect(execute).toHaveBeenCalledTimes(1);
      const { text, params } = render((execute.mock.calls[0] as unknown[])[0]);
      expect(text).toBe(
        'select LENGTH(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE("path", ?, ?), ?, ?), ?, ?), ?, ?), ?, ?), ?, ?), ?, ?), ?, ?), ?, ?), ?, ?)) as "depth", COUNT(*) as "occurence" from "upload_folders" group by "depth"'
      );
      expect(params).toEqual([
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
