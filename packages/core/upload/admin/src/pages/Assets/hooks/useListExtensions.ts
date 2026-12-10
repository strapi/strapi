import { useMemo } from 'react';

import { usePluginListHeaders, usePluginToolbarFilters } from '@strapi/admin/strapi-admin';

import { HOOKS } from '../../../constants';
import { TABLE_HEADERS } from '../constants';

import type { MixedItem } from '../utils/mergeMixedList';
import type {
  PluginListHeader,
  ResolvedPluginListHeader,
  unstable_InjectableSettingsListToolbarFilter as InjectableToolbarFilter,
} from '@strapi/admin/strapi-admin';

/**
 * A header of the table view. A header a plugin adds renders its cells with `cellFormatter`,
 * which gets the row: `{ kind: 'folder', folder }` or `{ kind: 'asset', asset }`
 */
type MediaLibraryTableHeader = PluginListHeader<MixedItem>;

/** Arguments of the `HOOKS.INJECT_COLUMN_IN_TABLE` hook */
interface InjectMediaLibraryColumnsArgs {
  displayedHeaders: MediaLibraryTableHeader[];
}

/** Arguments of the `HOOKS.INJECT_IN_FILTERS` hook */
interface InjectMediaLibraryFiltersArgs {
  displayedFilters: InjectableToolbarFilter[];
}

type ResolvedTableHeader = ResolvedPluginListHeader<MixedItem> & {
  isVisuallyHidden?: boolean;
};

/**
 * The filters plugins add to the toolbar, and their values to send with the list requests. The
 * page has no popover filters: its own filters are not `Filters.Filter`
 */
const useListPluginFilters = (): ReturnType<typeof usePluginToolbarFilters> =>
  usePluginToolbarFilters(HOOKS.INJECT_IN_FILTERS);

/**
 * The headers of the table view, with the ones plugins add when `withPluginColumns` is set. Name
 * stays first and actions last: plugin columns go between them, in the order the hook returns
 */
const useTableHeaders = (withPluginColumns: boolean): ResolvedTableHeader[] => {
  const headers = usePluginListHeaders<MixedItem>(HOOKS.INJECT_COLUMN_IN_TABLE, TABLE_HEADERS, {
    withPluginHeaders: withPluginColumns,
    first: 'name',
    last: 'actions',
  });

  return useMemo(
    () => headers.map((header) => ({ ...header, isVisuallyHidden: header.name === 'actions' })),
    [headers]
  );
};

export { useListPluginFilters, useTableHeaders };
export type {
  InjectMediaLibraryColumnsArgs,
  InjectMediaLibraryFiltersArgs,
  MediaLibraryTableHeader,
  ResolvedTableHeader,
};
