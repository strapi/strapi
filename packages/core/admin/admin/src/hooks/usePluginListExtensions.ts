import * as React from 'react';

import { useIntl } from 'react-intl';

import { useStrapiApp } from '../features/StrapiApp';

import { resolveLabel, useSettingsListPluginParams } from './useSettingsListExtensions';

import type {
  InjectableSettingsListToolbarFilter,
  SettingsListToolbarFilter,
} from './useSettingsListExtensions';
import type { MessageDescriptor } from 'react-intl';

/**
 * A header of a list page. A header a plugin adds renders its cells with `cellFormatter`
 */
interface PluginListHeader<TItem> {
  name: string;
  label: string | MessageDescriptor;
  cellFormatter?: (item: TItem) => React.ReactNode;
}

type ResolvedPluginListHeader<TItem> = Omit<PluginListHeader<TItem>, 'label'> & {
  label: string;
};

// Read back from the URL as an object key: a digits-only name turns into an array index, and `&`,
// `=` or `[` break the query string
const KEY_PATTERN = /^(?!\d+$)[\w-]+$/;

const isToolbarFilter = (filter: unknown): filter is InjectableSettingsListToolbarFilter => {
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
 * The filters plugins add to the toolbar of a list page, and their values to send with its list
 * requests. The page's waterfall hook gets `{ displayedFilters }`, empty, and takes toolbar
 * filters only
 */
const usePluginToolbarFilters = (
  hookName: string
): {
  toolbarFilters: SettingsListToolbarFilter[];
  /** Encoded, for the list requests */
  plugins?: Record<string, Record<string, string>>;
} => {
  const runHookWaterfall = useStrapiApp(
    'usePluginToolbarFilters',
    (state) => state.runHookWaterfall
  );

  const toolbarFilters = React.useMemo<SettingsListToolbarFilter[]>(() => {
    // A new array each run: a handler that pushes into it can't add its filter twice. When the
    // last handler returns nothing, the page has no filters. A handler before it would still
    // throw, as with every waterfall hook
    const displayedFilters = runHookWaterfall<{ displayedFilters: unknown[] } | undefined>(
      hookName,
      { displayedFilters: [] }
    )?.displayedFilters;

    const seen = new Set<string>();

    return (Array.isArray(displayedFilters) ? displayedFilters : [])
      .filter((filter): filter is InjectableSettingsListToolbarFilter => {
        if (isToolbarFilter(filter)) {
          return true;
        }

        console.warn(
          `[${hookName}]: skipped an entry that is not a toolbar filter. It needs \`placement: 'toolbar'\`, a \`pluginId\` and a \`name\` made of letters, digits, \`_\` and \`-\` (not only digits), and a React \`Component\`.`,
          filter
        );

        return false;
      })
      .filter(({ pluginId, name }) => {
        // Two filters for one URL key would fight over it: the first one wins
        const key = JSON.stringify([pluginId, name]);

        if (seen.has(key)) {
          console.warn(
            `[${hookName}]: skipped a second filter for \`plugins[${pluginId}][${name}]\`.`
          );

          return false;
        }

        seen.add(key);

        return true;
      })
      .map(({ pluginId, name, Component }) => ({ pluginId, name, Component }));
  }, [runHookWaterfall, hookName]);

  const { plugins } = useSettingsListPluginParams(toolbarFilters);

  return { toolbarFilters, plugins };
};

const isListHeader = (header: unknown): header is PluginListHeader<unknown> => {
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
 * The headers of a list page, with the ones plugins add. The page's waterfall hook gets
 * `{ displayedHeaders }`, copies of `coreHeaders`, which must be a stable array.
 *
 * `first` and `last` name core headers that keep their place; the others follow the order the
 * hook returns. A header named like a core one gets no `cellFormatter`: the page renders its core
 * cell. Without `withPluginHeaders`, the hook doesn't run
 */
const usePluginListHeaders = <TItem>(
  hookName: string,
  coreHeaders: PluginListHeader<TItem>[],
  {
    withPluginHeaders = true,
    first,
    last,
  }: { withPluginHeaders?: boolean; first?: string; last?: string } = {}
): ResolvedPluginListHeader<TItem>[] => {
  const runHookWaterfall = useStrapiApp('usePluginListHeaders', (state) => state.runHookWaterfall);
  const { formatMessage } = useIntl();

  return React.useMemo(() => {
    // Copies: a handler that splices the list or edits a header must not change the core headers.
    // When the last handler returns nothing, the core columns stay
    const headers: unknown = withPluginHeaders
      ? runHookWaterfall<{ displayedHeaders: PluginListHeader<TItem>[] } | undefined>(hookName, {
          displayedHeaders: coreHeaders.map((header) => ({ ...header })),
        })?.displayedHeaders
      : coreHeaders;
    const coreNames = new Set(coreHeaders.map(({ name }) => name));
    const seen = new Set<string>();
    // Plugins can be plain JS: skip what is not a header, and a name already shown
    const candidates: unknown[] = Array.isArray(headers) ? headers : coreHeaders;
    const columns = candidates.filter((header): header is PluginListHeader<TItem> => {
      if (!isListHeader(header)) {
        console.warn(
          `[${hookName}]: skipped an entry that is not a header. It needs a \`name\` and a \`label\` (a string or a message descriptor with an \`id\`).`,
          header
        );

        return false;
      }

      if (seen.has(header.name)) {
        console.warn(`[${hookName}]: skipped a second header named \`${header.name}\`.`);

        return false;
      }

      seen.add(header.name);

      return true;
    });
    // The returned header when there is one, so a plugin can relabel it; the core one otherwise
    const pinned = (name: string | undefined) => {
      const header =
        name === undefined
          ? undefined
          : (columns.find((column) => column.name === name) ??
            coreHeaders.find((column) => column.name === name));

      return header ? [header] : [];
    };
    const middle = columns.filter(({ name }) => name !== first && name !== last);

    return [...pinned(first), ...middle, ...pinned(last)].map(({ name, label, cellFormatter }) => ({
      name,
      label: resolveLabel(label, formatMessage),
      cellFormatter:
        coreNames.has(name) || typeof cellFormatter !== 'function' ? undefined : cellFormatter,
    }));
  }, [runHookWaterfall, hookName, coreHeaders, withPluginHeaders, first, last, formatMessage]);
};

export { usePluginListHeaders, usePluginToolbarFilters };
export type { PluginListHeader, ResolvedPluginListHeader };
