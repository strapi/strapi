import type { Page, Request } from '@playwright/test';

import { Navigation } from '../../../components';
import { EditViewPage, ListViewPage } from '../../../pages';

/** Steps the relations-on-the-fly specs share. They start from the base seed. */

export const WEST_HAM = 'West Ham post match analysis';

/** Opens a seeded entry from the list view of its content type, and waits for its edit view. */
export const openEntry = async (page: Page, displayName: string, title: string) => {
  const list = new ListViewPage(page);
  await list.open(displayName);
  await list.openEntry(title);
  await new EditViewPage(page).waitFor(title);
};

/** Opens the `West Ham post match analysis` article of the base seed. */
export const openWestHam = (page: Page) => openEntry(page, 'Article', WEST_HAM);

/** Opens the `UK Shop` single type of the base seed. */
export const openShop = async (page: Page) => {
  await new Navigation(page).openContentManager('Shop');
  await new EditViewPage(page).waitFor('UK Shop');
};

/**
 * Records the `PUT` requests to a parent entry while `act` runs: connecting an entry created or
 * published in the relation modal must not save the parent, which would persist its unsaved
 * changes along with it.
 */
export const parentUpdatesDuring = async (
  page: Page,
  parentPath: string,
  act: () => Promise<void>
): Promise<string[]> => {
  const updates: string[] = [];
  const track = (request: Request) => {
    if (request.method() === 'PUT' && request.url().includes(parentPath)) {
      updates.push(request.url());
    }
  };
  page.on('request', track);
  try {
    await act();
  } finally {
    page.off('request', track);
  }
  return updates;
};
