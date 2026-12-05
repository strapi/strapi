import type { Core } from '@strapi/types';

import { CHAPTER, createLinkTestDb } from '../../../../__tests__/link-test-db';
import type { Engine, LinkTestDb } from '../../../../__tests__/link-test-db';
import { collect } from '../../../../__tests__/test-utils';
import { DEFAULT_DETAILED_WARNING_LIMIT } from '../../../../utils/capped-warnings';
import { createLinksStream, formatOrphanedLinksExportSummary } from '../links';

describe.each<Engine>(['knex', 'drizzle'])('createLinksStream (%s engine)', (engine) => {
  let t: LinkTestDb;

  beforeEach(async () => {
    t = await createLinkTestDb(engine);
  });

  afterEach(async () => {
    await t.destroy();
  });

  /** A chapter linked to `orphanCount` nodes that no longer exist */
  const buildStrapiWithOrphans = async (orphanCount: number) => {
    await t.insert('dt_chapters', [{ id: 1 }]);
    await t.insert(
      'dt_chapters_nodes_lnk',
      Array.from({ length: orphanCount }, (_, index) => ({
        chapter_id: 1,
        node_id: 100 + index,
        node_ord: index + 1,
      }))
    );

    return {
      ...t.strapi,
      db: t.db,
      contentTypes: { [CHAPTER]: {} },
      components: {},
    } as unknown as Core.Strapi;
  };

  test('warns for each omitted orphan link and emits a summary when the stream completes', async () => {
    const onWarning = jest.fn();
    const strapi = await buildStrapiWithOrphans(1);

    const links = await collect(createLinksStream(strapi, { onWarning }));

    expect(links).toEqual([]);
    expect(onWarning).toHaveBeenCalledTimes(2);
    expect(onWarning).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('Omitting link api::chapter.chapter:1 -> api::node.node:100 ')
    );
    expect(onWarning).toHaveBeenNthCalledWith(2, formatOrphanedLinksExportSummary(1));
  });

  test('caps detailed orphan warnings and still emits the full summary count', async () => {
    const onWarning = jest.fn();
    const orphanCount = DEFAULT_DETAILED_WARNING_LIMIT + 5;
    const strapi = await buildStrapiWithOrphans(orphanCount);

    await collect(createLinksStream(strapi, { onWarning }));

    const detailedWarnings = onWarning.mock.calls.filter(([message]) =>
      String(message).startsWith('Omitting link ')
    );
    const suppressionWarnings = onWarning.mock.calls.filter(([message]) =>
      String(message).includes('Further detailed warnings suppressed')
    );

    expect(detailedWarnings).toHaveLength(DEFAULT_DETAILED_WARNING_LIMIT);
    expect(suppressionWarnings).toHaveLength(1);
    expect(onWarning).toHaveBeenLastCalledWith(formatOrphanedLinksExportSummary(orphanCount));
  });
});
