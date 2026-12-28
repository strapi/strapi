import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react';

interface ListSettings {
  /**
   * Management affordances on list items: the right-click menu and the bulk
   * actions bar. A picker hosted elsewhere (the Content Manager asset picker)
   * turns them off — choosing an asset is not the place to delete or move it.
   */
  showItemActions: boolean;
  /**
   * "Folders (n)" / "Assets (n)" headings above each grid section, with a
   * divider between them. The page carries the count in its own header instead.
   */
  showSectionHeadings: boolean;
  /**
   * Narrowest a grid tile may get before the grid drops a column. Also the
   * `sizes` of the tile's preview image, so it must be an absolute length
   * such as `240px`, not a percentage.
   */
  gridMinTileWidth: string;
  /**
   * A "Select all" checkbox beside the grid's "Assets (n)" heading, the grid's
   * counterpart of the table's header checkbox. The page reaches select-all
   * from its bulk actions bar instead.
   */
  showGridSelectAll: boolean;
  /**
   * The columns plugins add to the table view (`unstable_inject-column-in-table`). The picker
   * shows the core columns only
   */
  showPluginColumns: boolean;
}

const DEFAULT_LIST_SETTINGS: ListSettings = {
  showItemActions: true,
  showSectionHeadings: false,
  gridMinTileWidth: '240px',
  showGridSelectAll: false,
  showPluginColumns: true,
};

const ListSettingsContext = createContext<ListSettings>(DEFAULT_LIST_SETTINGS);

interface ListSettingsProviderProps extends Partial<ListSettings> {
  children: ReactNode;
}

export const ListSettingsProvider = ({
  children,
  showItemActions = DEFAULT_LIST_SETTINGS.showItemActions,
  showSectionHeadings = DEFAULT_LIST_SETTINGS.showSectionHeadings,
  gridMinTileWidth = DEFAULT_LIST_SETTINGS.gridMinTileWidth,
  showGridSelectAll = DEFAULT_LIST_SETTINGS.showGridSelectAll,
  showPluginColumns = DEFAULT_LIST_SETTINGS.showPluginColumns,
}: ListSettingsProviderProps) => {
  const value = useMemo(
    () => ({
      showItemActions,
      showSectionHeadings,
      gridMinTileWidth,
      showGridSelectAll,
      showPluginColumns,
    }),
    [showItemActions, showSectionHeadings, gridMinTileWidth, showGridSelectAll, showPluginColumns]
  );

  return createElement(ListSettingsContext.Provider, { value }, children);
};

/** Without a provider, returns the Media Library page's settings. */
export const useListSettings = () => useContext(ListSettingsContext);
