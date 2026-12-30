import { useRef, useCallback, useMemo, useState, useEffect, type ChangeEvent } from 'react';

import {
  Layouts,
  Page,
  SettingsListToolbarFilters,
  useElementOnScreen,
  useIsMobile,
  useNotification,
  usePersistentState,
  withEncodedUserParams,
} from '@strapi/admin/strapi-admin';
import { Box, Flex, MenuItem, SimpleMenu, Typography, VisuallyHidden } from '@strapi/design-system';
import { ChevronDown, Files, Folder as FolderIcon, Link } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { styled, css } from 'styled-components';

import { useAIMetadataEnabled } from '../../hooks/useAIMetadataEnabled';
import { useMediaLibraryPermissions } from '../../hooks/useMediaLibraryPermissions';
import { useTracking, MEDIA_LIBRARY_LOCATION } from '../../hooks/useTracking';
import { useUploadFromUrlsMutation, useUploadFilesMutation } from '../../services/api';
import { useGetUploadSettingsQuery } from '../../services/settings';
import { buildItemLocations } from '../../utils/itemLocations';
import { getTranslationKey } from '../../utils/translations';
import { typeFromMime } from '../../utils/typeFromMime';

import {
  AssetDetailsDrawerFromUrl,
  useAssetDetailsParam,
} from './components/AssetDetails/AssetDetailsDrawer';
import { AssetsSearchInput } from './components/AssetsSearchInput';
import {
  AssetsToolbar,
  SearchGroup,
  SearchScopeSlot,
  SearchSlot,
  ViewGroup,
} from './components/AssetsToolbar';
import { AssetsView } from './components/AssetsView';
import { AssetsDndProvider } from './components/Dnd/AssetsDndProvider';
import { DropFilesMessage, DropZoneWithOverlay } from './components/DropZone/UploadDropZone';
import { UploadDropZoneProvider } from './components/DropZone/UploadDropZoneContext';
import { FilterBadges } from './components/FilterBadges';
import { FilterMenu } from './components/FilterMenu';
import { FolderFormDialog } from './components/FolderFormDialog';
import { FolderHeaderTitle } from './components/FolderHeaderTitle';
import { FOLDER_TREE_ROOT_SELECTOR, FolderTree } from './components/FolderTree/FolderTree';
import { ImportFromUrlDialog } from './components/ImportFromUrlDialog';
import { MainAreaContextMenu } from './components/MainAreaContextMenu';
import { ReadOnlyIndicator } from './components/ReadOnlyIndicator';
import { SearchScopeControls } from './components/SearchScopeControls';
import { SortMenu } from './components/SortMenu';
import { ViewToggle } from './components/ViewToggle';
import { localStorageKeys, viewOptions } from './constants';
import { AssetSelectionProvider, useAssetSelection } from './hooks/useAssetSelection';
import { useAssetsList } from './hooks/useAssetsList';
import { BusyAssetsProvider } from './hooks/useBusyAssets';
import { useFolderInfo } from './hooks/useFolderInfo';
import { useListPluginFilters } from './hooks/useListExtensions';
import { useListQueryParams } from './hooks/useListQueryParams';
import { useListScrollRestoration } from './hooks/useListScrollRestoration';
import { getListQueryKey } from './utils/listQueryKey';
import { assetKey, folderKey } from './utils/selection';

import type { UploadFileInfo } from '../../../../shared/contracts/files';

// Module-level so the header sentinel's observer isn't rebuilt every render.
const HEADER_SENTINEL_OPTIONS: IntersectionObserverInit = { threshold: 0 };

const ITEM_COUNT_MESSAGE = {
  id: getTranslationKey('header.content.item-count'),
  defaultMessage: '{count, plural, =1 {# item} other {# items}}',
};

/* -------------------------------------------------------------------------------------------------
 * ClearSelectionOnChange
 *
 * Selection is list-scoped: it resets when the user is looking at a different list.
 * The list fingerprint is getListQueryKey() — folder, search (term and scope), sort, filter.
 *
 * Hybrid rule: infinite scroll does not change the key (selection persists), and
 * neither does the table/grid toggle — both views render the same list.
 * Search/sort/filter changes do (selection clears) — same mental model as folder nav.
 * -----------------------------------------------------------------------------------------------*/

interface ClearSelectionOnChangeProps {
  listQueryKey: string;
}

const ClearSelectionOnChange = ({ listQueryKey }: ClearSelectionOnChangeProps) => {
  const { clear } = useAssetSelection();

  useEffect(() => {
    clear();
  }, [listQueryKey, clear]);

  return null;
};

/* -------------------------------------------------------------------------------------------------
 * AssetsPage
 * -----------------------------------------------------------------------------------------------*/

// A single sticky header — same layout scrolled or not, so the toolbar
// alignment can't reflow the way the shared sticky header did. Once the list
// scrolls under it, it shrinks (reduced vertical padding + a shadow to lift it
// off the rows), like the sticky headers elsewhere in the admin. Horizontal
// padding stays responsive (passed as props); only the vertical rhythm + shadow
// change here so they can animate.
//
// What the header loses in height it gets back as a bottom margin. The page must
// keep its height: a list that barely overflows would otherwise stop scrolling
// once the header shrinks, which grows the header back and moves the rows, even
// under a click.
const StickyHeader = styled(Box)<{ $compact: boolean; $hasBadges: boolean }>`
  position: sticky;
  top: 0;
  z-index: 2;
  /* Transparent at rest (the grey page shows through); an opaque background +
     shadow appear only once it sticks and content scrolls under it. */
  background: transparent;
  /* Horizontal padding matches the list's default spacing (Layouts.Content /
     RESPONSIVE_DEFAULT_SPACING: 4 / 6 / 10) so the header lines up with the rows. */
  padding: ${({ theme }) => `${theme.spaces[6]} ${theme.spaces[4]}`};
  transition:
    padding 0.2s ease,
    margin-bottom 0.2s ease,
    background 0.2s ease,
    box-shadow 0.2s ease;

  ${({ theme }) => theme.breakpoints.medium} {
    padding-left: ${({ theme }) => theme.spaces[6]};
    padding-right: ${({ theme }) => theme.spaces[6]};
  }
  ${({ theme }) => theme.breakpoints.large} {
    padding-left: ${({ theme }) => theme.spaces[10]};
    padding-right: ${({ theme }) => theme.spaces[10]};
  }

  /* Compacting is scoped to medium and up, where the header actually sticks. On
     mobile it scrolls away with the list, so shrinking it mid-scroll animated a
     header the user could no longer see — the transition read as a glitch on the
     way back up rather than as the header settling. */
  ${({ $compact, $hasBadges, theme }) =>
    $compact &&
    css`
      ${theme.breakpoints.medium} {
        /* Header padding + Toolbar margin + FilterBadges padding */
        margin-bottom: calc(
          2 * (${theme.spaces[6]} - ${theme.spaces[3]}) +
            (${theme.spaces[5]} - ${theme.spaces[2]}) +
            ${$hasBadges ? `(${theme.spaces[6]} - ${theme.spaces[1]})` : '0px'}
        );
        padding-top: ${theme.spaces[3]};
        padding-bottom: ${theme.spaces[3]};
        padding-left: ${theme.spaces[4]};
        padding-right: ${theme.spaces[4]};
        background: ${theme.colors.neutral0};
        box-shadow: ${theme.shadows.tableShadow};
      }
      ${theme.breakpoints.large} {
        padding-left: ${theme.spaces[6]};
        padding-right: ${theme.spaces[6]};
      }
    `}
`;

// New button aligns with the title, not the toolbar.
const TitleRow = styled(Flex)`
  justify-content: space-between;
  align-items: center;
  gap: ${({ theme }) => theme.spaces[4]};

  ${({ theme }) => theme.breakpoints.medium} {
    align-items: flex-start;
  }

  h1 {
    font-size: 1.8rem;
  }
`;

const Toolbar = styled(AssetsToolbar)<{ $compact: boolean }>`
  margin-top: ${({ theme }) => theme.spaces[5]};
  transition: margin-top 0.2s ease;

  /* Tightening the gap to the title belongs to the compact header, so it is
     scoped to the breakpoints that compact. On mobile the header never sticks,
     and this was the last thing still shifting as the page scrolled. */
  ${({ $compact, theme }) =>
    $compact &&
    css`
      ${theme.breakpoints.medium} {
        margin-top: ${theme.spaces[2]};
      }
    `}
`;

export const AssetsPage = () => {
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const { openDetails } = useAssetDetailsParam();
  const { canCreate: canCreateAnywhere, canUpdate } = useMediaLibraryPermissions();
  const { toolbarFilters, plugins } = useListPluginFilters();
  const [{ query }, setQuery] = useListQueryParams<{ filters?: string; plugins?: unknown }>();

  const {
    currentFolderId,
    navigateToFolderId,
    searchQuery,
    isSearching,
    canSearchAll,
    isSearchingAll,
    setSearchingAll,
    clearSearch,
    listSort,
    listFilters,
    assets,
    subscribers: assetPageSubscribers,
    pagination,
    isLoadingAssets,
    isFetchingMore,
    hasNextPage,
    fetchNextPage,
    assetsError,
    folders,
    isLoadingFolders,
  } = useAssetsList({ plugins });
  const { title, itemCount, isReadOnly, readOnlyReason } = useFolderInfo(currentFolderId);
  // Nothing is uploaded or created in a read-only folder
  const canCreate = canCreateAnywhere && !isReadOnly;
  const isMobile = useIsMobile();
  const showFolderBreadcrumb = isMobile && currentFolderId !== null && !isSearching && !!title;

  // Both move affordances (drag and the bulk bar) resolve each item's parent
  // from the rows on screen — while searching, results span subfolders and the
  // folder currently open says nothing about where an item lives.
  const itemLocations = useMemo(() => buildItemLocations(assets, folders), [assets, folders]);

  // Items the server sent as read-only stay out of the selection: every bulk action changes them
  const readOnlyKeys = useMemo(() => {
    const keys = [
      ...folders.filter((folder) => folder.readOnly).map((folder) => folderKey(folder.id)),
      ...assets.filter((asset) => asset.readOnly).map((asset) => assetKey(asset.id)),
    ];

    // Keep the provider's empty default, and its callbacks, when nothing is read-only
    return keys.length > 0 ? new Set(keys) : undefined;
  }, [assets, folders]);

  const itemCountLabel = formatMessage(ITEM_COUNT_MESSAGE, { count: itemCount });

  const pageHeaderTitle = title
    ? `${title} (${itemCountLabel})`
    : formatMessage({ id: 'app.loading', defaultMessage: 'Loading...' });

  const [isCreateFolderDialogOpen, setIsCreateFolderDialogOpen] = useState(false);

  // View state
  const [view, setView] = usePersistentState(localStorageKeys.view, viewOptions.GRID);
  const isGridView = view === viewOptions.GRID;

  // Dialog state
  const [isUrlDialogOpen, setIsUrlDialogOpen] = useState(false);

  // Refs
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadDropZoneRef = useRef<HTMLDivElement>(null);

  // Shrink the sticky header once the list scrolls beneath it. A zero-height
  // sentinel sits at the very top of the scroll content; when it leaves the
  // viewport we're scrolled → compact.
  const [isHeaderCompact, setIsHeaderCompact] = useState(false);
  const onHeaderSentinelVisibility = useCallback(
    (isVisible: boolean) => setIsHeaderCompact(!isVisible),
    []
  );
  const headerSentinelRef = useElementOnScreen<HTMLDivElement>(
    onHeaderSentinelVisibility,
    HEADER_SENTINEL_OPTIONS
  );

  // Upload handlers
  const [uploadFiles] = useUploadFilesMutation();
  const [uploadFromUrls] = useUploadFromUrlsMutation();
  // `concurrentUploadRequests` echoes the app config. Missing settings (still
  // loading, no permission) fall back to sequential — never faster than the
  // server asked for.
  const { data: settings } = useGetUploadSettingsQuery();
  const concurrency = settings?.data?.concurrentUploadRequests ?? 1;
  // Drives the post-upload AI metadata phase shown per row in the progress
  // dialog. No mime argument: the files are not known until they are picked,
  // and the server filters the batch on the same allowlist anyway.
  const isAiMetadataEnabled = useAIMetadataEnabled();
  const { trackUsage } = useTracking();

  const uploadFilesToFolder = async (files: globalThis.File[], folderId: number | null) => {
    if (files.length === 0) return;

    // Mirror the legacy `willAddMediaLibraryAssets` payload: the count of files
    // about to upload, broken down by asset type.
    const assetsCountByType = files.reduce<Record<string, number>>((acc, file) => {
      const type = typeFromMime(file.type);
      acc[type] = (acc[type] ?? 0) + 1;
      return acc;
    }, {});
    trackUsage('willAddMediaLibraryAssets', {
      location: MEDIA_LIBRARY_LOCATION,
      ...assetsCountByType,
    });

    const formData = new FormData();
    const fileInfoArray: UploadFileInfo[] = [];

    files.forEach((file) => {
      formData.append('files', file);
      fileInfoArray.push({
        name: file.name,
        caption: null,
        alternativeText: null,
        folder: folderId,
      });
    });

    formData.append('fileInfo', JSON.stringify(fileInfoArray));
    try {
      await uploadFiles({
        formData,
        totalFiles: files.length,
        concurrency,
        generateAiMetadata: Boolean(isAiMetadataEnabled),
      }).unwrap();
    } catch {
      // Error is already dispatched to store from the API queryFn
    }
  };

  const handleFileSelect = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    // The input stays in the tab order even when "New" is hidden
    if (canCreate && files && files.length > 0) {
      trackUsage('didSelectFile', { source: 'computer', location: MEDIA_LIBRARY_LOCATION });
      await uploadFilesToFolder(Array.from(files), currentFolderId);
    }
    e.target.value = '';
  };

  const handleDrop = async (files: globalThis.File[]) => {
    // Defence in depth: the provider is `disabled` without `assets.create`
    // (so onDrop won't fire), but guard here too in case it's ever wired live.
    if (!canCreate) return;
    trackUsage('didSelectFile', { source: 'computer', location: MEDIA_LIBRARY_LOCATION });
    await uploadFilesToFolder(files, currentFolderId);
  };

  // Files dropped from the desktop on a read-only folder: say why nothing uploads
  const handleRefusedDrop = () => {
    toggleNotification({
      type: 'warning',
      message:
        readOnlyReason ??
        formatMessage({
          id: getTranslationKey('list.read-only-folder.upload'),
          defaultMessage: 'This folder is read-only: nothing can be uploaded into it.',
        }),
    });
  };

  const handleUrlUpload = async (urls: string[]) => {
    trackUsage('didSelectFile', { source: 'url', location: MEDIA_LIBRARY_LOCATION });
    // Counts-by-type aren't available client-side for the URL flow (the server
    // fetches the files), so this fires the event with location only.
    trackUsage('willAddMediaLibraryAssets', { location: MEDIA_LIBRARY_LOCATION });
    try {
      await uploadFromUrls({
        urls,
        folderId: currentFolderId,
        generateAiMetadata: Boolean(isAiMetadataEnabled),
      }).unwrap();
    } catch {
      // Error is already dispatched to store from the API queryFn
    }
  };

  // The view is deliberately absent: table and grid render the same list, so
  // toggling views keeps the selection.
  const listQueryKey = getListQueryKey({
    folderId: currentFolderId,
    search: searchQuery,
    searchAll: isSearchingAll,
    // Folder position changes the render order too — selection must reset.
    sort: `${listSort.assetsSort};folders=${listSort.foldersPosition}`,
    filter: listFilters.serialized || null,
    plugins,
  });

  // One write for both: the empty state's "Clear filters" also clears the toolbar filters
  const handleClearFilters = () => {
    if (plugins) {
      setQuery(
        withEncodedUserParams(query, { filters: undefined, plugins: undefined }),
        'push',
        true
      );
    } else {
      listFilters.clearFilters();
    }
  };

  const scrollAnchorRef = useListScrollRestoration(listQueryKey);

  return (
    <>
      <UploadDropZoneProvider
        onDrop={handleDrop}
        disabled={!canCreate}
        onRefusedDrop={canCreateAnywhere && isReadOnly ? handleRefusedDrop : undefined}
      >
        <AssetSelectionProvider disabled={!canUpdate} readOnlyKeys={readOnlyKeys}>
          <BusyAssetsProvider>
            <AssetsDndProvider locations={itemLocations}>
              <ClearSelectionOnChange listQueryKey={listQueryKey} />
              <Layouts.Root
                sideNav={
                  <FolderTree
                    currentFolderId={currentFolderId}
                    showActiveFolder={!isSearchingAll}
                    onSelectFolder={navigateToFolderId}
                    backgroundContextMenu={
                      <MainAreaContextMenu
                        disabled={!canCreate}
                        containerSelector={FOLDER_TREE_ROOT_SELECTOR}
                        onCreateFolder={() => setIsCreateFolderDialogOpen(true)}
                        onImportFiles={handleFileSelect}
                        onImportFromUrl={() => setIsUrlDialogOpen(true)}
                      />
                    }
                  />
                }
              >
                <Page.Main>
                  <Box ref={uploadDropZoneRef}>
                    <VisuallyHidden>
                      <input type="file" ref={fileInputRef} onChange={handleFileChange} multiple />
                    </VisuallyHidden>

                    {/* Zero-height marker: leaves the viewport as soon as the list
                      scrolls, flipping the header into its compact state. */}
                    <Box ref={headerSentinelRef} height={0} aria-hidden />
                    <Box ref={scrollAnchorRef} height={0} aria-hidden />

                    {/* Renders no wrapper: it listens on the scrolling column
                        itself, so the header band and the padding below the list
                        are both in the hit area. Interactive controls, the table
                        header row and the list items are excluded — see
                        MainAreaContextMenu. */}
                    <MainAreaContextMenu
                      disabled={!canCreate}
                      locations={itemLocations}
                      onCreateFolder={() => setIsCreateFolderDialogOpen(true)}
                      onImportFiles={handleFileSelect}
                      onImportFromUrl={() => setIsUrlDialogOpen(true)}
                    />
                    <StickyHeader
                      $compact={isHeaderCompact}
                      $hasBadges={listFilters.filters.length > 0}
                    >
                      <TitleRow>
                        <Flex alignItems="center" minWidth={0}>
                          {showFolderBreadcrumb ? (
                            <FolderHeaderTitle
                              currentFolderId={currentFolderId}
                              title={title}
                              onSelectFolder={navigateToFolderId}
                            />
                          ) : (
                            <Typography variant="alpha" tag="h1">
                              {pageHeaderTitle}
                            </Typography>
                          )}
                          <ReadOnlyIndicator readOnly={isReadOnly} reason={readOnlyReason} />
                        </Flex>
                        {canCreate && (
                          <SimpleMenu
                            popoverPlacement="bottom-end"
                            variant="default"
                            endIcon={<ChevronDown />}
                            label={formatMessage({
                              id: getTranslationKey('new'),
                              defaultMessage: 'New',
                            })}
                          >
                            <MenuItem
                              onSelect={() => setIsCreateFolderDialogOpen(true)}
                              startIcon={<FolderIcon />}
                            >
                              {formatMessage({
                                id: getTranslationKey('folder.create.title'),
                                defaultMessage: 'New folder',
                              })}
                            </MenuItem>
                            <MenuItem onSelect={handleFileSelect} startIcon={<Files />}>
                              {formatMessage({
                                id: getTranslationKey('import-files'),
                                defaultMessage: 'File upload',
                              })}
                            </MenuItem>
                            <MenuItem
                              onSelect={() => setIsUrlDialogOpen(true)}
                              startIcon={<Link />}
                            >
                              {formatMessage({
                                id: getTranslationKey('import-from-url'),
                                defaultMessage: 'File upload from URL',
                              })}
                            </MenuItem>
                          </SimpleMenu>
                        )}
                      </TitleRow>
                      {showFolderBreadcrumb && (
                        <Typography variant="epsilon" textColor="neutral600" tag="p">
                          {itemCountLabel}
                        </Typography>
                      )}

                      <Toolbar $compact={isHeaderCompact}>
                        <SearchGroup $isSearching={isSearching}>
                          <Box>
                            <FilterMenu listFilters={listFilters} />
                          </Box>
                          <SearchSlot>
                            <AssetsSearchInput />
                          </SearchSlot>
                          {isSearching && (
                            <SearchScopeSlot>
                              <SearchScopeControls
                                canSearchAll={canSearchAll}
                                isSearchingAll={isSearchingAll}
                                onSearchingAllChange={setSearchingAll}
                                resultCount={
                                  isLoadingAssets || isLoadingFolders || assetsError
                                    ? undefined
                                    : folders.length + (pagination?.total ?? 0)
                                }
                              />
                            </SearchScopeSlot>
                          )}
                        </SearchGroup>
                        {toolbarFilters.length > 0 && (
                          // Mobile: a row of its own. Wider: right before Sort
                          <div className="basis-full md:basis-auto">
                            <SettingsListToolbarFilters filters={toolbarFilters} />
                          </div>
                        )}
                        <ViewGroup>
                          <Box>
                            <SortMenu sort={listSort} showFoldersGroup={!isGridView} />
                          </Box>
                          <ViewToggle view={view} onChange={setView} />
                        </ViewGroup>
                      </Toolbar>

                      <FilterBadges listFilters={listFilters} compact={isHeaderCompact} />
                    </StickyHeader>

                    <Layouts.Content>
                      {/* Renders nothing — keeps every loaded page's query subscribed
                          so a rename/delete refreshes the whole list. */}
                      {assetPageSubscribers}
                      <DropZoneWithOverlay>
                        <DropFilesMessage
                          uploadDropZoneRef={uploadDropZoneRef}
                          folderName={title}
                        />
                        <AssetsView
                          view={view}
                          folders={folders}
                          isLoadingFolders={isLoadingFolders}
                          assets={assets}
                          isLoadingAssets={isLoadingAssets}
                          isFetchingMore={isFetchingMore}
                          hasNextPage={hasNextPage}
                          fetchNextPage={fetchNextPage}
                          error={assetsError}
                          locations={itemLocations}
                          searchQuery={searchQuery}
                          assetsSort={listSort.assetsSort}
                          foldersPosition={listSort.foldersPosition}
                          hasActiveFilters={listFilters.filters.length > 0 || plugins !== undefined}
                          onClearFilters={handleClearFilters}
                          onAssetItemClick={openDetails}
                          onAddAssets={handleFileSelect}
                          canAddAssets={canCreate}
                          onClearSearch={clearSearch}
                        />
                      </DropZoneWithOverlay>
                    </Layouts.Content>
                  </Box>
                </Page.Main>
              </Layouts.Root>
            </AssetsDndProvider>
          </BusyAssetsProvider>
        </AssetSelectionProvider>
      </UploadDropZoneProvider>
      <FolderFormDialog
        open={isCreateFolderDialogOpen}
        mode="create"
        parentFolderName={title}
        parentFolderId={currentFolderId}
        onClose={() => setIsCreateFolderDialogOpen(false)}
      />
      <ImportFromUrlDialog
        open={isUrlDialogOpen}
        onClose={() => setIsUrlDialogOpen(false)}
        onUpload={handleUrlUpload}
      />
      <AssetDetailsDrawerFromUrl />
    </>
  );
};
