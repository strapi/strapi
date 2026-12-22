import { useIsDesktop } from '@strapi/admin/strapi-admin';
import {
  Checkbox,
  Flex,
  Loader,
  RawTable,
  RawTbody,
  RawTd,
  RawTh,
  RawThead,
  RawTr,
  Tooltip,
  Typography,
  VisuallyHidden,
} from '@strapi/design-system';
import { Folder as FolderIcon, WarningCircle } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { styled, css } from 'styled-components';

import { TruncatedText } from '../../../components/TruncatedText';
import { useTracking } from '../../../hooks/useTracking';
import { formatBytes } from '../../../utils/files';
import { getAssetIcon } from '../../../utils/getAssetIcon';
import { isEventFromWithin } from '../../../utils/isEventFromWithin';
import { getTranslationKey } from '../../../utils/translations';
import { ASSET_DETAILS_TRIGGER_PROPS, ASSET_ITEM_CONTROL_PROPS } from '../constants';
import { useAssetSelection } from '../hooks/useAssetSelection';
import { useBusyAssetsOptional } from '../hooks/useBusyAssets';
import { useFolderNavigation } from '../hooks/useFolderNavigation';
import { useTableHeaders, type ResolvedTableHeader } from '../hooks/useListExtensions';
import { useListSettings } from '../hooks/useListSettings';
import { type MixedItem } from '../utils/mergeMixedList';
import { buildRenderedKeys } from '../utils/renderedKeys';
import { assetKey, folderKey, getSelectAllState, type ItemKey } from '../utils/selection';

import { AssetActionsMenu } from './AssetActionsMenu';
import { useAssetsDndOptional } from './Dnd/AssetsDndProvider';
import { useFileDraggable, useFolderDraggableDroppable } from './Dnd/useAssetDnd';
import { FolderActionsMenu } from './FolderActionsMenu';
import { ItemBadges } from './ItemBadges';
import { useItemContextMenuTrigger } from './ItemContextMenu';
import { ReadOnlyIndicator } from './ReadOnlyIndicator';

import type { File } from '../../../../../shared/contracts/files';
import type { Folder } from '../../../../../shared/contracts/folders';

const EMPTY_FOLDERS: NonNullable<AssetsTableProps['folders']> = [];

const StyledTable = styled(RawTable)`
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  border: 1px solid ${({ theme }) => theme.colors.neutral150};
  border-radius: 4px;
  overflow: hidden;

  /* An auto layout lets every column but the name size itself to its content,
     so the dates never wrap. The name cell is what absorbs the leftover and
     ellipsizes — see NameTd. */
  table-layout: auto;
`;

const StyledThead = styled(RawThead)`
  background: ${({ theme }) => theme.colors.neutral100};

  tr {
    border-bottom: 1px solid ${({ theme }) => theme.colors.neutral150};
  }
`;

/**
 * Column sizing, applied to the header and body cells alike.
 *
 * `hug` shrinks a column to its content: `width: 1%` is a floor the content
 * overrides, and `nowrap` stops a date breaking across lines.
 *
 * `flex` claims everything left over. `width: 100%` asks for all of it and
 * `max-width: 0` is what allows the cell to be narrower than its content, which
 * is what lets the name inside ellipsize instead of widening the table.
 */
const hugColumn = css`
  width: 1%;
  white-space: nowrap;
`;

const flexColumn = css`
  width: 100%;
  max-width: 0;
  overflow: hidden;
`;

const headerCellStyles = css`
  height: 40px;
  padding: 0 ${({ theme }) => theme.spaces[4]};
  text-align: left;
`;

const StyledTh = styled(RawTh)<{ $flex?: boolean }>`
  ${headerCellStyles}

  ${({ $flex }) => ($flex ? flexColumn : hugColumn)}
`;

const StyledTd = styled(RawTd)`
  padding: 0 ${({ theme }) => theme.spaces[4]};
  border-bottom: 1px solid ${({ theme }) => theme.colors.neutral150};
`;

/** The name column: takes whatever the others leave and ellipsizes. */
const NameTd = styled(StyledTd)`
  ${flexColumn}
`;

/** Every other column: as wide as its content, never wrapping. */
const HugTd = styled(StyledTd)`
  ${hugColumn}
`;

const StyledTr = styled.tr<{
  $isDragging?: boolean;
  $isMovePending?: boolean;
  $isBusy?: boolean;
  $isValidDropTarget?: boolean;
  $isInvalidDropTarget?: boolean;
  $isSelected?: boolean;
  /** Shown but not choosable here (the picker's `allowedTypes`). */
  $isUnselectable?: boolean;
}>`
  height: 48px;
  user-select: none;
  background: ${({ theme, $isSelected }) =>
    $isSelected ? theme.colors.primary100 : theme.colors.neutral0};
  cursor: ${({ $isMovePending, $isBusy, $isInvalidDropTarget, $isUnselectable }) => {
    if ($isMovePending || $isBusy) {
      return 'wait';
    }

    return $isInvalidDropTarget || $isUnselectable ? 'not-allowed' : 'pointer';
  }};
  opacity: ${({ $isDragging, $isBusy, $isUnselectable }) =>
    $isDragging || $isBusy || $isUnselectable ? 0.4 : 1};
  pointer-events: ${({ $isMovePending, $isBusy }) => ($isMovePending || $isBusy ? 'none' : 'auto')};

  ${({ $isValidDropTarget, theme }) =>
    $isValidDropTarget &&
    css`
      background: ${theme.colors.primary100};
      outline: 1px dashed ${theme.colors.primary600};
      outline-offset: -1px;
    `}

  &:hover {
    background: ${({ theme }) => theme.colors.primary100};
  }

  &:focus-visible {
    outline: 2px solid ${({ theme }) => theme.colors.primary600};
    outline-offset: -2px;
  }

  &:last-child {
    ${StyledTd} {
      border-bottom: 0;
    }
  }
`;

// The trailing actions column ("..." menu), sized by name rather than as the
// last column: where the column is hidden (the Content Manager asset picker),
// the last column is the name or the size, which must not shrink to this.
const ActionsTd = styled(StyledTd)`
  width: 5.6rem;
  white-space: nowrap;
`;

const ActionsTh = styled(StyledTh)`
  width: 5.6rem;
  white-space: nowrap;
`;

// Leading checkbox column. Fixed narrow width so it holds its own column under
// the mobile fixed table-layout (a 1% width would collapse and let the name
// cell's preview overlap the control).
const CheckboxTd = styled(StyledTd)`
  width: 5.6rem;
  white-space: nowrap;
`;

const CheckboxTh = styled(StyledTh)`
  width: 5.6rem;
  white-space: nowrap;
`;

// The checkbox column's header when there is no select-all (a single-value
// picker): a plain cell, since as an empty `RawTh` the design system's grid
// would make the cell itself a Tab stop.
const EmptyCheckboxTh = styled.th.attrs({ role: 'gridcell' })`
  ${headerCellStyles}
  width: 5.6rem;
  white-space: nowrap;
`;

// Flags an asset whose caption or alternative text is empty — mirrors the
// per-field warning shown in the details drawer. Pushed to the far end of the
// name cell (shrink 0 so a long name never crowds it out).
const MetadataWarning = styled(WarningCircle)`
  flex-shrink: 0;
  width: 1.6rem;
  height: 1.6rem;

  path {
    fill: ${({ theme }) => theme.colors.warning500};
  }
`;

// The asset filename is its own interactive element: clicking it opens the
// details drawer instead of selecting the row.
const NameButton = styled.button`
  display: inline-flex;
  max-width: 100%;
  // A flex item next to the read-only lock: without this it keeps the full
  // name's width and pushes the lock out instead of truncating
  min-width: 0;
  border: none;
  background: transparent;
  padding: 0;
  margin: 0;
  cursor: pointer;
  text-align: left;
  color: inherit;
  font: inherit;

  &:focus-visible {
    outline: 2px solid ${({ theme }) => theme.colors.primary600};
    outline-offset: 2px;
    border-radius: 2px;
  }
`;

// Shields the row from its own controls (checkbox, "..." trigger) without
// severing propagation for the menu's portaled content — those events are React
// children of the cell but not DOM descendants, and Radix needs them to reach
// `document` to dismiss its layers.
const stopRowEvent = (e: React.SyntheticEvent) => {
  if (isEventFromWithin(e)) {
    e.stopPropagation();
  }
};

interface AssetPreviewCellProps {
  asset: File;
}

const AssetPreviewCell = ({ asset }: AssetPreviewCellProps) => {
  const { ext, mime } = asset;

  const DocIcon = getAssetIcon(mime, ext);

  return (
    <Flex
      justifyContent="center"
      alignItems="center"
      borderRadius="4px"
      color="neutral500"
      width="3.2rem"
      height="3.2rem"
      shrink={0}
    >
      <DocIcon width={20} height={20} />
    </Flex>
  );
};

interface AssetRowProps {
  asset: File;
  /** The cells between the name and the actions, in order */
  columns: ResolvedTableHeader[];
  orderedItemKeys: ItemKey[];
  onAssetItemClick: (assetId: number) => void;
}

const AssetRow = ({ asset, columns, orderedItemKeys, onAssetItemClick }: AssetRowProps) => {
  const isDesktop = useIsDesktop();
  const { formatDate, formatMessage } = useIntl();
  const { isMovePending } = useAssetsDndOptional() ?? { isMovePending: false };
  const { attributes, listeners, setNodeRef, isDragging, dragData } = useFileDraggable(asset);
  const { isEnabled, isSelected, toggle, selectRange, getSelectability } = useAssetSelection();
  const { showItemActions } = useListSettings();
  const busyMessage = useBusyAssetsOptional()?.getBusyMessage(asset.id) ?? null;
  const openContextMenu = useItemContextMenuTrigger();

  const key = assetKey(asset.id);
  const selected = isSelected(key);
  const selectability = getSelectability(key);

  // Caption and alternative text apply to every file type — same "empty =
  // falsy" rule as the drawer's per-field warning.
  const isMetadataMissing = !asset.caption || !asset.alternativeText;
  const metadataMissingLabel = formatMessage({
    id: getTranslationKey('list.table.row.metadata-missing'),
    defaultMessage: 'This asset is missing metadata (caption or alternative text).',
  });

  // Plain click opens the asset details; pointer selection lives on the
  // checkbox only. Modifier clicks keep the selection semantics: shift selects
  // a range, cmd/ctrl toggles.
  //
  // The containment guard on this and the handler below is what keeps the
  // actions menu's portaled dialogs — React children of this row — from
  // opening the details drawer or toggling the selection.
  const handleRowClick = (e: React.MouseEvent) => {
    if (!isEventFromWithin(e)) {
      return;
    }

    if (e.shiftKey) {
      selectRange(orderedItemKeys, key);
    } else if (e.metaKey || e.ctrlKey) {
      toggle(key);
    } else {
      onAssetItemClick(asset.id);
    }
  };

  // Desktop: Space toggles selection (additive), Enter opens the details drawer.
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isEventFromWithin(e)) {
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      onAssetItemClick(asset.id);
    } else if (e.key === ' ') {
      e.preventDefault();
      toggle(key);
    }
  };

  const handleNameClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onAssetItemClick(asset.id);
  };

  const handleCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.shiftKey) {
      selectRange(orderedItemKeys, key);
    } else {
      toggle(key);
    }
  };

  return (
    <StyledTr
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      {...ASSET_DETAILS_TRIGGER_PROPS}
      $isDragging={isDragging}
      $isMovePending={isMovePending}
      $isBusy={busyMessage !== null}
      $isSelected={selected}
      $isUnselectable={selectability === 'disabled'}
      tabIndex={0}
      role="row"
      // Right-click opens this asset's own actions, or the selection's when it
      // is part of one. Still marked as "not the background gesture" so
      // MainAreaContextMenu's create menu stays out of it.
      data-native-context-menu
      onContextMenu={(e: React.MouseEvent) => {
        if (isEventFromWithin(e)) {
          openContextMenu?.(e, key, { kind: 'asset', asset, dragData });
        }
      }}
      onDragStart={(e) => e.preventDefault()}
      onClick={handleRowClick}
      onKeyDown={handleKeyDown}
      onPointerDown={(e: React.PointerEvent) => {
        if (isEventFromWithin(e)) {
          listeners?.onPointerDown?.(e);
        }
      }}
    >
      {/* The column exists whenever selection is on (at every viewport width);
          a row outside the selection keeps an empty cell so columns line up. */}
      {isEnabled && (
        <CheckboxTd {...ASSET_ITEM_CONTROL_PROPS} onClick={stopRowEvent} onKeyDown={stopRowEvent}>
          {selectability !== 'hidden' && (
            <Flex>
              <Checkbox
                checked={selected}
                disabled={selectability !== 'enabled'}
                onClick={handleCheckboxClick}
                aria-label={formatMessage(
                  {
                    id: getTranslationKey('list.table.row.select'),
                    defaultMessage: 'Select {name}',
                  },
                  { name: asset.name }
                )}
              />
            </Flex>
          )}
        </CheckboxTd>
      )}
      <NameTd>
        <Flex alignItems="center">
          <Flex alignItems="center" justifyContent="space-between" gap={2} flex={1} minWidth={0}>
            <Flex gap={3} alignItems="center" minWidth={0}>
              {/* The row is dimmed and inert while busy; the spinner in place of the
                thumbnail is what says so positively. Its label carries the reason
                to screen readers — the row itself has no other announcement. */}
              {busyMessage !== null ? (
                <Flex justifyContent="center" width="3.2rem" height="3.2rem">
                  <Loader small>{busyMessage}</Loader>
                </Flex>
              ) : (
                <AssetPreviewCell asset={asset} />
              )}
              <Flex direction="column" alignItems="flex-start" minWidth={0}>
                <Flex alignItems="center" maxWidth="100%">
                  <NameButton type="button" onClick={handleNameClick}>
                    <TruncatedText textColor="neutral800" fontWeight="semiBold">
                      {asset.name}
                    </TruncatedText>
                  </NameButton>
                  <ReadOnlyIndicator readOnly={asset.readOnly} reason={asset.readOnlyReason} />
                </Flex>
                {!isDesktop && (
                  <Typography textColor="neutral600" variant="pi">
                    {asset.size ? formatBytes(asset.size, 1) : '-'}
                  </Typography>
                )}
              </Flex>
            </Flex>
            {isMetadataMissing && (
              <Tooltip label={metadataMissingLabel}>
                <MetadataWarning aria-label={metadataMissingLabel} role="img" />
              </Tooltip>
            )}
          </Flex>
          <ItemBadges kind="file" item={asset} />
        </Flex>
      </NameTd>
      {columns.map(({ name, cellFormatter }) => (
        <HugTd key={name}>
          {cellFormatter ? (
            cellFormatter({ kind: 'asset', asset })
          ) : (
            <Typography textColor="neutral600">
              {name === 'createdAt' &&
                (asset.createdAt
                  ? formatDate(new Date(asset.createdAt), { dateStyle: 'long' })
                  : '-')}
              {name === 'updatedAt' &&
                (asset.updatedAt
                  ? formatDate(new Date(asset.updatedAt), { dateStyle: 'long' })
                  : '-')}
              {name === 'size' && (asset.size ? formatBytes(asset.size, 1) : '-')}
            </Typography>
          )}
        </HugTd>
      ))}
      {/* The row owns click, Enter and Space; none of them should reach it from
          the menu trigger (Enter would open the details drawer). */}
      {showItemActions && (
        <ActionsTd
          {...ASSET_ITEM_CONTROL_PROPS}
          onClick={stopRowEvent}
          onKeyDown={stopRowEvent}
          onPointerDown={stopRowEvent}
        >
          <Flex justifyContent="flex-end">
            <AssetActionsMenu asset={asset} dragData={dragData} />
          </Flex>
        </ActionsTd>
      )}
    </StyledTr>
  );
};

const FolderTr = styled(StyledTr)`
  &:hover {
    background: ${({ theme }) => theme.colors.primary100};
  }
`;

interface FolderRowProps {
  folder: Folder;
  columns: ResolvedTableHeader[];
  orderedItemKeys: ItemKey[];
}

const FolderRow = ({ folder, columns, orderedItemKeys }: FolderRowProps) => {
  const { formatDate, formatMessage } = useIntl();
  const { navigateToFolder } = useFolderNavigation();
  const { isEnabled, isSelected, toggle, selectRange, getSelectability } = useAssetSelection();
  const { showItemActions } = useListSettings();
  const openContextMenu = useItemContextMenuTrigger();
  const { isMovePending } = useAssetsDndOptional() ?? { isMovePending: false };
  const {
    dragData,
    draggable: { attributes, listeners, setNodeRef: setDragRef, isDragging },
    droppable: { setNodeRef: setDropRef },
    showValidDropHighlight,
    showInvalidDropCursor,
  } = useFolderDraggableDroppable(folder);

  const key = folderKey(folder.id);

  // Folders share the selection mechanism with assets. Only the plain-click
  // semantic differs: it navigates into the folder instead of selecting it.
  //
  // The containment guard on this and the handlers below is what keeps the
  // actions menu's portaled dialogs — React children of this row — from
  // navigating into the folder or starting a drag.
  const handleRowClick = (e: React.MouseEvent) => {
    if (!isEventFromWithin(e)) {
      return;
    }

    if (e.shiftKey) {
      selectRange(orderedItemKeys, key);
    } else if (e.metaKey || e.ctrlKey) {
      toggle(key);
    } else {
      navigateToFolder(folder);
    }
  };

  // Enter navigates into the folder, Space toggles selection (same as assets).
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isEventFromWithin(e)) {
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      navigateToFolder(folder);
    } else if (e.key === ' ') {
      e.preventDefault();
      toggle(key);
    }
  };

  const handleCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.shiftKey) {
      selectRange(orderedItemKeys, key);
    } else {
      toggle(key);
    }
  };

  return (
    <FolderTr
      ref={(node) => {
        setDragRef(node);
        setDropRef(node);
      }}
      {...attributes}
      {...listeners}
      $isDragging={isDragging}
      $isMovePending={isMovePending}
      $isValidDropTarget={showValidDropHighlight}
      $isInvalidDropTarget={showInvalidDropCursor}
      $isSelected={isSelected(key)}
      tabIndex={0}
      role="row"
      // Right-click opens this folder's own actions, or the selection's when it
      // is part of one. Still marked as "not the background gesture" so
      // MainAreaContextMenu's create menu stays out of it.
      data-native-context-menu
      onContextMenu={(e: React.MouseEvent) => {
        if (isEventFromWithin(e)) {
          openContextMenu?.(e, key, { kind: 'folder', folder, dragData });
        }
      }}
      onDragStart={(e: React.DragEvent) => {
        if (isEventFromWithin(e)) {
          e.preventDefault();
        }
      }}
      onClick={handleRowClick}
      onKeyDown={handleKeyDown}
      onPointerDown={(e: React.PointerEvent) => {
        if (isEventFromWithin(e)) {
          listeners?.onPointerDown?.(e);
        }
      }}
    >
      {isEnabled && (
        <CheckboxTd onClick={stopRowEvent} onKeyDown={stopRowEvent}>
          {getSelectability(key) !== 'hidden' && (
            <Flex>
              <Checkbox
                checked={isSelected(key)}
                disabled={getSelectability(key) !== 'enabled'}
                onClick={handleCheckboxClick}
                aria-label={formatMessage(
                  {
                    id: getTranslationKey('list.table.row.select'),
                    defaultMessage: 'Select {name}',
                  },
                  { name: folder.name }
                )}
              />
            </Flex>
          )}
        </CheckboxTd>
      )}
      <NameTd>
        <Flex alignItems="center">
          <Flex gap={3} alignItems="center" flex={1} minWidth={0}>
            <Flex
              justifyContent="center"
              alignItems="center"
              borderRadius="4px"
              color="neutral600"
              width="3.2rem"
              height="3.2rem"
              shrink={0}
            >
              <FolderIcon width={20} height={20} />
            </Flex>
            <Flex minWidth={0}>
              <TruncatedText textColor="neutral800" fontWeight="semiBold">
                {folder.name}
              </TruncatedText>
              <ReadOnlyIndicator
                readOnly={folder.readOnly}
                reason={folder.readOnlyReason}
                marginLeft={3}
              />
            </Flex>
          </Flex>
          <ItemBadges kind="folder" item={folder} />
        </Flex>
      </NameTd>
      {columns.map(({ name, cellFormatter }) => (
        <HugTd key={name}>
          {cellFormatter ? (
            cellFormatter({ kind: 'folder', folder })
          ) : (
            <Typography textColor="neutral600">
              {name === 'createdAt' &&
                (folder.createdAt
                  ? formatDate(new Date(folder.createdAt), { dateStyle: 'long' })
                  : '-')}
              {name === 'updatedAt' &&
                (folder.updatedAt
                  ? formatDate(new Date(folder.updatedAt), { dateStyle: 'long' })
                  : '-')}
              {name === 'size' && '-'}
            </Typography>
          )}
        </HugTd>
      ))}
      {/* The row owns click, Enter and Space; none of them should reach it from
          the menu trigger (Enter would navigate into the folder). */}
      {showItemActions && (
        <ActionsTd onClick={stopRowEvent} onKeyDown={stopRowEvent} onPointerDown={stopRowEvent}>
          <Flex justifyContent="flex-end">
            <FolderActionsMenu folder={folder} dragData={dragData} />
          </Flex>
        </ActionsTd>
      )}
    </FolderTr>
  );
};

interface AssetsTableProps {
  assets: File[];
  folders?: Folder[];
  /**
   * When set ("Folders: Mixed with files"), rows render in this interleaved
   * order instead of folders-first. Range selection follows the same order.
   */
  mixedItems?: MixedItem[] | null;
  /** Keys of the rendered rows, in render order. Owned by the view. */
  renderedKeys?: ItemKey[];
  onAssetItemClick: (assetId: number) => void;
}

export const AssetsTable = ({
  assets,
  folders = EMPTY_FOLDERS,
  mixedItems = null,
  renderedKeys,
  onAssetItemClick,
}: AssetsTableProps) => {
  const isDesktop = useIsDesktop();
  const { formatMessage } = useIntl();
  const { isEnabled, canSelectAll, selectedKeys, selectAll, deselectAll, getSelectability } =
    useAssetSelection();
  const { showItemActions, showPluginColumns } = useListSettings();
  const { trackUsage } = useTracking();
  const headers = useTableHeaders(showPluginColumns);

  // Below the desktop breakpoint only the name (and actions) column is kept —
  // the date/size columns don't fit; size moves under the name as a subtitle.
  const visibleHeaders = (
    isDesktop ? headers : headers.filter((h) => h.name === 'name' || h.name === 'actions')
  ).filter((h) => showItemActions || h.name !== 'actions');
  const columns = visibleHeaders.filter((h) => h.name !== 'name' && h.name !== 'actions');

  // The checkbox column is a dedicated structural column (not part of
  // TABLE_HEADERS), shown whenever selection is on.
  const showCheckboxColumn = isEnabled;
  const colCount = visibleHeaders.length + (showCheckboxColumn ? 1 : 0);

  const totalRows = folders.length + assets.length;

  // Render order — folders first by default, or the interleaved mixed order.
  // Range selection follows it.
  const orderedItemKeys: ItemKey[] =
    renderedKeys ?? buildRenderedKeys({ folders, assets, mixedItems });
  // Select-all only reaches what can be selected: folders in the picker, or
  // assets outside its `allowedTypes`, are left out.
  const selectableKeys = orderedItemKeys.filter((key) => getSelectability(key) === 'enabled');
  const { allSelected, isIndeterminate } = getSelectAllState(selectedKeys, selectableKeys);

  const handleSelectAll = () => {
    if (allSelected) {
      deselectAll(selectableKeys);
    } else {
      trackUsage('didSelectAllMediaLibraryElements');
      selectAll(selectableKeys);
    }
  };

  // The empty state is owned by the page (`AssetsView` renders `EmptyState`) — an
  // empty table renders nothing at all, not headers over an empty body.
  if (totalRows === 0) {
    return null;
  }

  return (
    <StyledTable colCount={colCount} rowCount={(mixedItems ? mixedItems.length : totalRows) + 1}>
      <StyledThead>
        <RawTr>
          {showCheckboxColumn && canSelectAll && (
            <CheckboxTh>
              <Flex>
                <Checkbox
                  checked={isIndeterminate ? 'indeterminate' : allSelected}
                  disabled={selectableKeys.length === 0}
                  onCheckedChange={handleSelectAll}
                  aria-label={formatMessage({
                    id: getTranslationKey('list.table.header.select-all'),
                    defaultMessage: 'Select all',
                  })}
                />
              </Flex>
            </CheckboxTh>
          )}
          {showCheckboxColumn && !canSelectAll && <EmptyCheckboxTh />}
          {visibleHeaders.map((header) => {
            const isVisuallyHidden = 'isVisuallyHidden' in header && header.isVisuallyHidden;

            if (isVisuallyHidden) {
              return (
                <ActionsTh key={header.name}>
                  <VisuallyHidden>
                    {formatMessage({
                      id: getTranslationKey('table.header.actions'),
                      defaultMessage: 'actions',
                    })}
                  </VisuallyHidden>
                </ActionsTh>
              );
            }

            return (
              <StyledTh key={header.name} $flex={header.name === 'name'}>
                <Typography textColor="neutral600" variant="sigma">
                  {header.label}
                </Typography>
              </StyledTh>
            );
          })}
        </RawTr>
      </StyledThead>
      <RawTbody>
        {mixedItems?.map((item) =>
          item.kind === 'folder' ? (
            <FolderRow
              key={`folder-${item.folder.id}`}
              folder={item.folder}
              columns={columns}
              orderedItemKeys={orderedItemKeys}
            />
          ) : (
            <AssetRow
              key={item.asset.id}
              asset={item.asset}
              columns={columns}
              orderedItemKeys={orderedItemKeys}
              onAssetItemClick={onAssetItemClick}
            />
          )
        )}
        {!mixedItems &&
          folders.map((folder) => (
            <FolderRow
              key={`folder-${folder.id}`}
              folder={folder}
              columns={columns}
              orderedItemKeys={orderedItemKeys}
            />
          ))}
        {!mixedItems &&
          assets.map((asset) => (
            <AssetRow
              key={asset.id}
              asset={asset}
              columns={columns}
              orderedItemKeys={orderedItemKeys}
              onAssetItemClick={onAssetItemClick}
            />
          ))}
      </RawTbody>
    </StyledTable>
  );
};
