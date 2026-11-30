import { useMemo, type ComponentProps, type ReactNode } from 'react';

import { useSettingsListPluginParams, useStrapiApp } from '@strapi/admin/strapi-admin';
import { useIntl } from 'react-intl';

import { HOOKS } from '../../../constants';
import { TABLE_HEADERS } from '../constants';

import type { MixedItem } from '../utils/mergeMixedList';
import type {
  unstable_InjectableSettingsListToolbarFilter as InjectableToolbarFilter,
  SettingsListToolbarFilters,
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

// Read back from the URL as an object key: a digits-only name turns into an array index, and `&`,
// `=` or `[` break the query string
const KEY_PATTERN = /^(?!\d+$)[\w-]+$/;

const isToolbarFilter = (filter: unknown): filter is InjectableToolbarFilter => {
  if (filter === null || typeof filter !== 'object') {
    return false;
  }

  const { placement, pluginId, name, Component } = filter as Record<string, unknown>;

  return (
    placement === 'toolbar' &&
    typeof pluginId === 'string' &&
    KEY_PATTERN.test(pluginId) &&
    typeof name === 'string' &&
    KEY_PATTERN.test(name) &&
    // A function component, or an object one (memo, forwardRef)
    (typeof Component === 'function' ||
      (typeof Component === 'object' && Component !== null && '$$typeof' in Component))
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
    // A new array each run: a handler that pushes into it can't add its filter twice. When the
    // last handler returns nothing, the page has no filters. A handler before it would still
    // throw, as with every waterfall hook
    const displayedFilters = runHookWaterfall<InjectMediaLibraryFiltersArgs | undefined>(
      HOOKS.INJECT_IN_FILTERS,
      { displayedFilters: [] }
    )?.displayedFilters;

    const seen = new Set<string>();

    // The page has no popover filters: its own filters are not `Filters.Filter`
    return (Array.isArray(displayedFilters) ? displayedFilters : [])
      .filter((filter): filter is InjectableToolbarFilter => {
        if (isToolbarFilter(filter)) {
          return true;
        }

        console.warn(
          `[${HOOKS.INJECT_IN_FILTERS}]: skipped an entry that is not a toolbar filter. It needs \`placement: 'toolbar'\`, a \`pluginId\` and a \`name\` made of letters, digits, \`_\` and \`-\` (not only digits), and a React \`Component\`.`,
          filter
        );

        return false;
      })
      .filter(({ pluginId, name }) => {
        // Two filters for one URL key would fight over it: the first one wins
        const key = JSON.stringify([pluginId, name]);

        if (seen.has(key)) {
          console.warn(
            `[${HOOKS.INJECT_IN_FILTERS}]: skipped a second filter for \`plugins[${pluginId}][${name}]\`.`
          );

          return false;
        }

        seen.add(key);

        return true;
      })
      .map(({ pluginId, name, Component }) => ({ pluginId, name, Component }));
  }, [runHookWaterfall]);

  const { plugins } = useSettingsListPluginParams(toolbarFilters);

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
    (typeof label === 'string' ||
      // `formatMessage` throws on a descriptor without an `id`
      (typeof label === 'object' &&
        label !== null &&
        typeof (label as { id?: unknown }).id === 'string'))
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
    // Copies: a handler that splices the list or edits a header must not change the core headers.
    // When the last handler returns nothing, the core columns stay
    const headers: unknown = withPluginColumns
      ? runHookWaterfall<InjectMediaLibraryColumnsArgs | undefined>(HOOKS.INJECT_COLUMN_IN_TABLE, {
          displayedHeaders: TABLE_HEADERS.map((header) => ({ ...header })),
        })?.displayedHeaders
      : TABLE_HEADERS;
    const byName = (name: string): MediaLibraryTableHeader[] =>
      TABLE_HEADERS.filter((header) => header.name === name);
    const seen = new Set<string>();
    // Plugins can be plain JS: skip what is not a header, and a name already shown
    const candidates: unknown[] = Array.isArray(headers) ? headers : TABLE_HEADERS;
    const columns = candidates.filter((header): header is MediaLibraryTableHeader => {
      if (!isTableHeader(header)) {
        console.warn(
          `[${HOOKS.INJECT_COLUMN_IN_TABLE}]: skipped an entry that is not a header. It needs a \`name\` and a \`label\` (a string or a message descriptor with an \`id\`).`,
          header
        );

        return false;
      }

      if (seen.has(header.name)) {
        console.warn(
          `[${HOOKS.INJECT_COLUMN_IN_TABLE}]: skipped a second header named \`${header.name}\`.`
        );

        return false;
      }

      seen.add(header.name);

      // Placed first and last below
      return header.name !== 'name' && header.name !== 'actions';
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
