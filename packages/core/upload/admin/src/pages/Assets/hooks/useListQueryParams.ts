import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';

import { deepEncodeQueryValues, useQueryParams } from '@strapi/admin/strapi-admin';
import { parse, stringify } from 'qs';

type SetQuery<TQuery> = (nextParams: TQuery, method?: 'push' | 'remove', replace?: boolean) => void;

interface ListQueryState {
  search: string;
  setSearch: Dispatch<SetStateAction<string>>;
}

const ListQueryStateContext = createContext<ListQueryState | null>(null);

interface ListQueryStateProviderProps {
  children: ReactNode;
}

/**
 * Keeps the list query (folder, search, filters, sort) in memory instead of the
 * URL, for surfaces hosted inside another page — the Content Manager asset
 * picker would otherwise overwrite the entry's own URL. Without this provider,
 * `useListQueryParams` falls back to the URL, which is what the Media Library
 * page relies on.
 */
export const ListQueryStateProvider = ({ children }: ListQueryStateProviderProps) => {
  const [search, setSearch] = useState('');
  const value = useMemo(() => ({ search, setSearch }), [search]);

  return createElement(ListQueryStateContext.Provider, { value }, children);
};

/**
 * Drop-in for `useQueryParams` used by the list hooks. The in-memory store keeps
 * a serialized search string and goes through the same `qs` round trip as the
 * URL, so callers that pre-encode values (`withEncodedUserParams`,
 * `encodeSearchQuery`) read back exactly what they would from the URL.
 */
export const useListQueryParams = <TQuery extends object>() => {
  const [urlQuery, setUrlQuery] = useQueryParams<TQuery>();
  const memoryState = useContext(ListQueryStateContext);

  const memorySearch = memoryState?.search ?? '';
  const setMemorySearch = memoryState?.setSearch;

  const memoryQuery = useMemo(() => parse(memorySearch) as TQuery, [memorySearch]);

  const setMemoryQuery = useCallback<SetQuery<TQuery>>(
    (nextParams, method = 'push') => {
      if (!setMemorySearch) {
        return;
      }

      setMemorySearch((currentSearch) => {
        const currentQuery = parse(currentSearch) as Partial<TQuery>;
        let nextQuery: Partial<TQuery>;

        if (method === 'remove') {
          nextQuery = { ...currentQuery };
          Object.keys(nextParams).forEach((key) => {
            delete nextQuery[key as keyof TQuery];
          });
        } else {
          nextQuery = { ...currentQuery, ...nextParams };
        }

        return stringify(nextQuery, { encode: false });
      });
    },
    [setMemorySearch]
  );

  /**
   * The toolbar filter values (`plugins[<pluginId>][<name>]`) are read back decoded, and most
   * writes here only pass the params they change. Encoding them again on every write keeps a
   * value with `&` or `%` intact across folder, search and sort changes.
   */
  const { plugins } = urlQuery.query as { plugins?: unknown };
  const setUrlQueryKeepingPlugins = useCallback<SetQuery<TQuery>>(
    (...args) => {
      const [nextParams, method, replace] = args;

      if (plugins === undefined || 'plugins' in nextParams) {
        setUrlQuery(...args);

        return;
      }

      // `remove` would write the decoded values back: remove by setting the keys to undefined
      const params =
        method === 'remove'
          ? Object.fromEntries(Object.keys(nextParams).map((key) => [key, undefined]))
          : nextParams;

      setUrlQuery(
        { ...params, plugins: deepEncodeQueryValues(plugins) } as TQuery,
        'push',
        replace
      );
    },
    [plugins, setUrlQuery]
  );

  if (!memoryState) {
    return [urlQuery, setUrlQueryKeepingPlugins] as const;
  }

  return [{ query: memoryQuery, rawQuery: memorySearch }, setMemoryQuery] as const;
};
