import { useMemo, type ComponentProps, type ReactNode } from 'react';

import { unstable_useSettingsListPluginParams, useStrapiApp } from '@strapi/admin/strapi-admin';
import { useIntl } from 'react-intl';

import { HOOKS } from '../../../constants';
import { TABLE_HEADERS } from '../constants';

import type { MixedItem } from '../utils/mergeMixedList';
import type {
  unstable_InjectableSettingsListToolbarFilter as InjectableToolbarFilter,
  unstable_SettingsListToolbarFilters as SettingsListToolbarFilters,
} from '@strapi/admin/strapi-admin';
import type { MessageDescriptor } from 'react-intl';

/**
 * A header of the table view. A header a plugin adds renders its cells with `cellFormatter`
 */
interface MediaLibraryTableHeader {
  name: string;
  label: string | MessageDescriptor;
  /** Gets the row: `{ kind: 'folder', folder }` or `{ kind: 'asset', asset }` */
  cellFormatter?: (item: MixedItem) => ReactNode;
}

/** Arguments of the `HOOKS.INJECT_COLUMN_IN_TABLE` hook */
interface InjectMediaLibraryColumnsArgs {
  displayedHeaders: MediaLibraryTableHeader[];
}

/** Arguments of the `HOOKS.INJECT_IN_FILTERS` hook */
interface InjectMediaLibraryFiltersArgs {
  displayedFilters: InjectableToolbarFilter[];
}

type ToolbarFilter = ComponentProps<typeof SettingsListToolbarFilters>['filters'][number];

type ResolvedTableHeader = Omit<MediaLibraryTableHeader, 'label'> & {
  label: string;
  isVisuallyHidden?: boolean;
};

const resolveLabel = (
  label: string | MessageDescriptor,
  formatMessage: ReturnType<typeof useIntl>['formatMessage']
) => (typeof label === 'string' ? label : formatMessage(label));

const isToolbarFilter = (filter: unknown): filter is InjectableToolbarFilter => {
  if (filter === null || typeof filter !== 'object') {
    return false;
  }

  const { placement, pluginId, name, Component } = filter as Record<string, unknown>;

  return (
    placement === 'toolbar' &&
    typeof pluginId === 'string' &&
    pluginId !== '' &&
    typeof name === 'string' &&
    name !== '' &&
    // A function component, or an object one (memo, forwardRef)
    (typeof Component === 'function' || (typeof Component === 'object' && Component !== null))
  );
};

/**
 * The filters plugins add to the toolbar, and their values to send with the list requests
 */
const useListPluginFilters = (): {
  toolbarFilters: ToolbarFilter[];
  /** Encoded, for the list requests */
  plugins?: Record<string, Record<string, string>>;
} => {
  const runHookWaterfall = useStrapiApp('useListPluginFilters', (state) => state.runHookWaterfall);

  const toolbarFilters = useMemo<ToolbarFilter[]>(() => {
    // A new array each run: a handler that pushes into it can't add its filter twice. A handler
    // that returns nothing leaves no filters rather than breaking the page
    const displayedFilters = runHookWaterfall<InjectMediaLibraryFiltersArgs | undefined>(
      HOOKS.INJECT_IN_FILTERS,
      { displayedFilters: [] }
    )?.displayedFilters;

    const seen = new Set<string>();

    // The page has no popover filters: its own filters are not `Filters.Filter`
    return (Array.isArray(displayedFilters) ? displayedFilters : [])
      .filter(isToolbarFilter)
      .filter(({ pluginId, name }) => {
        // Two filters for one URL key would fight over it: the first one wins
        const key = `${pluginId}.${name}`;

        if (seen.has(key)) {
          return false;
        }

        seen.add(key);

        return true;
      })
      .map(({ pluginId, name, Component }) => ({ pluginId, name, Component }));
  }, [runHookWaterfall]);

  const { plugins } = unstable_useSettingsListPluginParams(toolbarFilters);

  return { toolbarFilters, plugins };
};

const CORE_HEADER_NAMES = new Set(TABLE_HEADERS.map(({ name }) => name));

const isTableHeader = (header: unknown): header is MediaLibraryTableHeader => {
  if (header === null || typeof header !== 'object') {
    return false;
  }

  const { name, label } = header as Record<string, unknown>;

  return (
    typeof name === 'string' &&
    name !== '' &&
    (typeof label === 'string' || (typeof label === 'object' && label !== null))
  );
};

/**
 * The headers of the table view, with the ones plugins add when `withPluginColumns` is set. Name
 * stays first and actions last: plugin columns go between them, in the order the hook returns
 */
const useTableHeaders = (withPluginColumns: boolean): ResolvedTableHeader[] => {
  const runHookWaterfall = useStrapiApp('useTableHeaders', (state) => state.runHookWaterfall);
  const { formatMessage } = useIntl();

  return useMemo(() => {
    // A copy: a handler that splices into it must not change the core headers. A handler that
    // returns nothing leaves the core columns
    const headers: unknown = withPluginColumns
      ? runHookWaterfall<InjectMediaLibraryColumnsArgs | undefined>(HOOKS.INJECT_COLUMN_IN_TABLE, {
          displayedHeaders: [...TABLE_HEADERS],
        })?.displayedHeaders
      : TABLE_HEADERS;
    const byName = (name: string): MediaLibraryTableHeader[] =>
      TABLE_HEADERS.filter((header) => header.name === name);
    const seen = new Set(['name', 'actions']);
    // Plugins can be plain JS: skip what is not a header, and a name already shown
    const candidates: unknown[] = Array.isArray(headers) ? headers : TABLE_HEADERS;
    const columns = candidates.filter((header): header is MediaLibraryTableHeader => {
      if (!isTableHeader(header) || seen.has(header.name)) {
        return false;
      }

      seen.add(header.name);

      return true;
    });

    return [...byName('name'), ...columns, ...byName('actions')].map(
      ({ name, label, cellFormatter }) => ({
        name,
        label: resolveLabel(label, formatMessage),
        // A header named like a core column renders the core cell
        cellFormatter:
          CORE_HEADER_NAMES.has(name) || typeof cellFormatter !== 'function'
            ? undefined
            : cellFormatter,
        isVisuallyHidden: name === 'actions',
      })
    );
  }, [runHookWaterfall, withPluginColumns, formatMessage]);
};

export { useListPluginFilters, useTableHeaders };
export type {
  InjectMediaLibraryColumnsArgs,
  InjectMediaLibraryFiltersArgs,
  MediaLibraryTableHeader,
  ResolvedTableHeader,
};
