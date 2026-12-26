import {
  Box,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  Divider,
  Flex,
  Typography,
} from '@strapi/design-system';
import { Folder as FolderIcon } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { styled, css } from 'styled-components';

import { TruncatedText } from '../../../components/TruncatedText';
import { ASSET_TYPES } from '../../../enums';
import { useTracking } from '../../../hooks/useTracking';
import { getAssetSubtitle, prefixFileUrlWithBackendUrl } from '../../../utils/files';
import { getAssetIcon } from '../../../utils/getAssetIcon';
import { isEventFromWithin } from '../../../utils/isEventFromWithin';
import { getTranslationKey } from '../../../utils/translations';
import { ASSET_DETAILS_TRIGGER_PROPS, ASSET_ITEM_CONTROL_PROPS } from '../constants';
import { useAssetSelection } from '../hooks/useAssetSelection';
import { useBusyAssetsOptional } from '../hooks/useBusyAssets';
import { useFolderNavigation } from '../hooks/useFolderNavigation';
import { useListSettings } from '../hooks/useListSettings';
import { buildRenderedKeys } from '../utils/renderedKeys';
import { assetKey, folderKey, getSelectAllState, type ItemKey } from '../utils/selection';

import { AssetActionsMenu } from './AssetActionsMenu';
import { BusyOverlay } from './BusyOverlay';
import { useAssetsDndOptional } from './Dnd/AssetsDndProvider';
import { isFromReorderHandle } from './Dnd/assetSortable';
import { ReorderHandle } from './Dnd/ReorderHandle';
import { useFileDraggable, useFolderDraggableDroppable } from './Dnd/useAssetDnd';
import { FolderActionsMenu } from './FolderActionsMenu';
import { ItemBadges } from './ItemBadges';
import { useItemContextMenuTrigger } from './ItemContextMenu';
import { ReadOnlyIndicator } from './ReadOnlyIndicator';

import type { File } from '../../../../../shared/contracts/files';
import type { Folder } from '../../../../../shared/contracts/folders';

const EMPTY_FOLDERS: NonNullable<AssetsGridProps['folders']> = [];

/* -------------------------------------------------------------------------------------------------
 * AssetsGrid
 * -----------------------------------------------------------------------------------------------*/

// Cards own click, Enter and Space; the controls sitting on them (checkbox, "..."
// menu) must not let those reach the card. Scoped to the wrapper's own DOM
// subtree so the menu's portaled content — a React child of the wrapper, but
// never a DOM descendant — still reaches `document`, where Radix listens in
// order to dismiss its layers.
const stopCardEvent = (e: React.SyntheticEvent) => {
  if (isEventFromWithin(e)) {
    e.stopPropagation();
  }
};

// Top-left selection checkbox overlaid on the asset preview, always visible.
const CheckboxOverlay = styled(Flex)`
  position: absolute;
  top: ${({ theme }) => theme.spaces[3]};
  left: ${({ theme }) => theme.spaces[3]};
  z-index: 1;
  box-shadow: ${({ theme }) => theme.shadows.filterShadow};
`;

const StyledCard = styled(Card)<{
  $isDragging?: boolean;
  $isMovePending?: boolean;
  $isBusy?: boolean;
  $isSelected?: boolean;
  /** Shown but not choosable here (the picker's `allowedTypes`). */
  $isUnselectable?: boolean;
}>`
  border: 1px solid
    ${({ theme, $isSelected }) => ($isSelected ? theme.colors.primary600 : theme.colors.neutral200)};
  border-radius: 8px;
  overflow: hidden;
  isolation: isolate;
  cursor: ${({ $isMovePending, $isBusy, $isUnselectable }) => {
    if ($isMovePending || $isBusy) return 'wait';
    return $isUnselectable ? 'not-allowed' : 'pointer';
  }};
  opacity: ${({ $isDragging, $isUnselectable }) => ($isDragging || $isUnselectable ? 0.4 : 1)};
  /* No opacity change while busy — the overlay does the dimming, and stacking
     one on the other would wash the card out. */
  pointer-events: ${({ $isMovePending, $isBusy }) => ($isMovePending || $isBusy ? 'none' : 'auto')};
  background: ${({ theme, $isSelected }) => ($isSelected ? theme.colors.primary100 : undefined)};
  /* Shift+click range selection must not highlight card text. */
  user-select: none;

  &:hover {
    background: ${({ theme }) => theme.colors.primary100};
  }

  &:focus-visible {
    outline: 2px solid ${({ theme }) => theme.colors.primary600};
    outline-offset: 2px;
  }
`;

/* -------------------------------------------------------------------------------------------------
 * FolderCard
 * -----------------------------------------------------------------------------------------------*/

const FoldersRow = styled(Box)`
  grid-column: 1 / -1;
`;

const StyledItemsGrid = styled(Box)<{ $minTileWidth: string }>`
  display: grid;
  grid-template-columns: ${({ $minTileWidth }) =>
    `repeat(auto-fill, minmax(min(${$minTileWidth}, 100%), 1fr))`};
  gap: ${({ theme }) => theme.spaces[4]};
`;

const ItemsGrid = (props: React.ComponentProps<typeof Box>) => {
  const { gridMinTileWidth } = useListSettings();

  return <StyledItemsGrid $minTileWidth={gridMinTileWidth} {...props} />;
};

const StyledFolderCard = styled(Flex)<{
  $isDragging?: boolean;
  $isMovePending?: boolean;
  $isValidDropTarget?: boolean;
  $isInvalidDropTarget?: boolean;
  $isSelected?: boolean;
}>`
  width: 100%;
  user-select: none;
  padding: ${({ theme }) => `${theme.spaces[2]} ${theme.spaces[3]}`}; // 8px 12px
  align-items: center;
  gap: ${({ theme }) => theme.spaces[2]}; // 8px
  border: 1px solid
    ${({ theme, $isSelected }) => ($isSelected ? theme.colors.primary600 : theme.colors.neutral200)};
  border-radius: ${({ theme }) => theme.borderRadius};
  background: ${({ theme, $isSelected }) =>
    $isSelected ? theme.colors.primary100 : theme.colors.neutral0};
  cursor: ${({ $isMovePending, $isInvalidDropTarget }) => {
    if ($isMovePending) {
      return 'wait';
    }

    return $isInvalidDropTarget ? 'not-allowed' : 'pointer';
  }};
  opacity: ${({ $isDragging }) => ($isDragging ? 0.4 : 1)};
  pointer-events: ${({ $isMovePending }) => ($isMovePending ? 'none' : 'auto')};
  transition: background 0.2s;

  ${({ $isValidDropTarget, theme }) =>
    $isValidDropTarget &&
    css`
      background: ${theme.colors.primary100};
      border: 1px dashed ${theme.colors.primary600};
    `}

  &:hover {
    background: ${({ theme }) => theme.colors.primary100};
  }

  &:focus-visible {
    outline: 2px solid ${({ theme }) => theme.colors.primary600};
    outline-offset: 2px;
  }
`;

const FolderIconContainer = styled(Flex)`
  flex-shrink: 0;
  color: ${({ theme }) => theme.colors.neutral600};
`;

const FolderName = styled(TruncatedText)`
  flex: 1;
  min-width: 0;
`;

interface FolderCardProps {
  folder: Folder;
  orderedItemKeys: ItemKey[];
}

const FolderCard = ({ folder, orderedItemKeys }: FolderCardProps) => {
  const { formatMessage } = useIntl();
  const { navigateToFolder } = useFolderNavigation();
  const { isMovePending } = useAssetsDndOptional() ?? { isMovePending: false };
  const { isSelected, toggle, selectRange, getSelectability } = useAssetSelection();
  const { showItemActions } = useListSettings();
  const openContextMenu = useItemContextMenuTrigger();
  const {
    dragData,
    draggable: { attributes, listeners, setNodeRef: setDragRef, isDragging },
    droppable: { setNodeRef: setDropRef },
    showValidDropHighlight,
    showInvalidDropCursor,
  } = useFolderDraggableDroppable(folder);

  const key = folderKey(folder.id);
  const selectability = getSelectability(key);

  const setNodeRef = (node: HTMLElement | null) => {
    setDragRef(node);
    setDropRef(node);
  };

  // Folders share the selection mechanism with assets (toggle, range,
  // select-all). Only the plain-click semantic differs: it navigates into the
  // folder instead of selecting it.
  //
  // The containment guard on this and the handlers below is what keeps the
  // actions menu's portaled dialogs — React children of this card — from
  // navigating into the folder or starting a drag.
  const handleClick = (e: React.MouseEvent) => {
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

  // Checkbox is the pointer path to selection; Shift extends the range.
  const handleCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.shiftKey) {
      selectRange(orderedItemKeys, key);
    } else {
      toggle(key);
    }
  };

  return (
    <StyledFolderCard
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      $isDragging={isDragging}
      $isMovePending={isMovePending}
      $isValidDropTarget={showValidDropHighlight}
      $isInvalidDropTarget={showInvalidDropCursor}
      $isSelected={isSelected(key)}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onPointerDown={(e: React.PointerEvent) => {
        if (isEventFromWithin(e)) {
          listeners?.onPointerDown?.(e);
        }
      }}
      role="listitem"
      tabIndex={0}
      // Right-click opens this folder's own actions, or the selection's when it
      // is part of one. Still marked as "not the background gesture" so
      // MainAreaContextMenu's create menu stays out of it.
      data-native-context-menu
      onContextMenu={(e: React.MouseEvent) => {
        if (isEventFromWithin(e)) {
          openContextMenu?.(e, key, { kind: 'folder', folder, dragData });
        }
      }}
    >
      {selectability !== 'hidden' && (
        <Flex onKeyDown={(e: React.KeyboardEvent) => e.stopPropagation()}>
          <Checkbox
            checked={isSelected(key)}
            disabled={selectability !== 'enabled'}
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
      <FolderIconContainer>
        <FolderIcon width={20} height={20} />
      </FolderIconContainer>
      <Flex flex={1} minWidth={0}>
        <FolderName textColor="neutral800">{folder.name}</FolderName>
        <ReadOnlyIndicator
          readOnly={folder.readOnly}
          reason={folder.readOnlyReason}
          marginLeft={2}
        />
        <ItemBadges kind="folder" item={folder} />
      </Flex>
      {showItemActions && (
        <Flex onClick={stopCardEvent} onKeyDown={stopCardEvent} onPointerDown={stopCardEvent}>
          <FolderActionsMenu folder={folder} dragData={dragData} />
        </Flex>
      )}
    </StyledFolderCard>
  );
};

/* -------------------------------------------------------------------------------------------------
 * AssetPreview
 * -----------------------------------------------------------------------------------------------*/

// The preview box is 16:10 (`padding-bottom: 62.5%`) and the image fills it
// with `object-fit: cover`.
const PREVIEW_ASPECT_RATIO = 0.625;

// How much a format may be stretched before a larger one is worth fetching.
// Without it, 3:2, 4:3 and 16:9 thumbnails fall a few pixels short of a 240px
// tile and every landscape image would load `small` on 1x screens too.
const PREVIEW_UPSCALE_TOLERANCE = 1.2;

/**
 * The widest preview box a format fills well enough, used as its `w`
 * descriptor. `cover` scales the image until both sides fill the box, so a
 * portrait or square format is limited by its height: a 104×156 thumbnail
 * only fills a box 104px wide (124px with the tolerance), far narrower than
 * a grid tile.
 */
const getPreviewWidth = (format?: { width?: number | null; height?: number | null }) => {
  if (!format?.width || !format?.height) {
    return undefined;
  }

  const coverWidth = Math.min(format.width, format.height / PREVIEW_ASPECT_RATIO);

  return Math.floor(coverWidth * PREVIEW_UPSCALE_TOLERANCE);
};

const PreviewContainer = styled(Box)`
  position: relative;
  width: 100%;
  padding-bottom: ${PREVIEW_ASPECT_RATIO * 100}%;
  height: 0;
  overflow: hidden;
  background: repeating-conic-gradient(
      ${({ theme }) => theme.colors.neutral100} 0% 25%,
      transparent 0% 50%
    )
    50% / 20px 20px;
`;

const StyledImage = styled.img`
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
`;

const IconPreview = styled(Flex)`
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  color: ${({ theme }) => theme.colors.neutral500};
  background: ${({ theme }) => theme.colors.neutral100};
`;

interface AssetPreviewProps {
  asset: File;
}

const AssetPreview = ({ asset }: AssetPreviewProps) => {
  const { alternativeText, ext, formats, mime, url, updatedAt, isLocal, isUrlSigned } = asset;
  const { gridMinTileWidth } = useListSettings();

  if (mime?.includes(ASSET_TYPES.Image)) {
    // Replace keeps the same hash/URL, so without a cache-buster the browser
    // serves the stale thumbnail after a Replace Media. `updatedAt`
    // changes on replace, so it re-fetches exactly once per replacement.
    // Skipped for signed URLs — an extra query param invalidates the signature.
    const cacheKey = updatedAt && !isUrlSigned ? new Date(updatedAt).getTime() : undefined;
    const appendCacheBuster = (raw: string) => {
      if (cacheKey === undefined) {
        return raw;
      }
      return raw.includes('?') ? `${raw}&v=${cacheKey}` : `${raw}?v=${cacheKey}`;
    };

    const rawMediaURL =
      prefixFileUrlWithBackendUrl(formats?.thumbnail?.url) ?? prefixFileUrlWithBackendUrl(url);
    const mediaURL = rawMediaURL ? appendCacheBuster(rawMediaURL) : rawMediaURL;

    // The thumbnail fits a 245×156 box, so it is upscaled on HiDPI screens,
    // and a portrait or square one is upscaled on 1x screens too: `cover`
    // stretches a 104×156 thumbnail across the whole tile width. Offer the
    // `small` format as a larger candidate. `small` only exists for images
    // larger than its breakpoint (and when responsive formats are enabled),
    // so it is optional.
    const rawLargerURL = formats?.thumbnail?.url
      ? prefixFileUrlWithBackendUrl(formats?.small?.url)
      : undefined;
    const largerURL = rawLargerURL ? appendCacheBuster(rawLargerURL) : undefined;

    // With the width each format fills, the browser picks the lightest one
    // that fills the tile at the screen's density: the thumbnail for most
    // landscape images on 1x screens, `small` for portrait, square and
    // panoramic ones and on HiDPI screens. `sizes` is the narrowest a tile
    // gets, so a landscape thumbnail can still be stretched in a wide tile,
    // as before. Without dimensions, fall back to offering `small` to HiDPI
    // screens only.
    const thumbnailWidth = getPreviewWidth(formats?.thumbnail);
    const largerWidth = getPreviewWidth(formats?.small);
    const hasPreviewWidths = thumbnailWidth !== undefined && largerWidth !== undefined;

    let srcSet: string | undefined;
    if (largerURL && hasPreviewWidths) {
      // A `small` that fills no wider a box than the thumbnail never helps.
      if (largerWidth > thumbnailWidth) {
        srcSet = `${mediaURL} ${thumbnailWidth}w, ${largerURL} ${largerWidth}w`;
      }
    } else if (largerURL) {
      srcSet = `${largerURL} 2x`;
    }

    if (mediaURL) {
      return (
        <PreviewContainer>
          <StyledImage
            src={mediaURL}
            srcSet={srcSet}
            sizes={srcSet && hasPreviewWidths ? gridMinTileWidth : undefined}
            alt={alternativeText || ''}
            // Only signed remote URLs need crossOrigin (cache collision with
            // the preview). Public/unsigned remote thumbnails must render
            // without a bucket CORS rule. See #26581.
            crossOrigin={!isLocal && isUrlSigned ? 'anonymous' : undefined}
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
          />
        </PreviewContainer>
      );
    }
  }

  const DocIcon = getAssetIcon(mime, ext);

  return (
    <PreviewContainer>
      <IconPreview justifyContent="center" alignItems="center">
        <DocIcon width={48} height={48} />
      </IconPreview>
    </PreviewContainer>
  );
};

/* -------------------------------------------------------------------------------------------------
 * AssetCard
 * -----------------------------------------------------------------------------------------------*/

const StyledCardHeader = styled(CardHeader)`
  position: relative;
  border-bottom: 1px solid ${({ theme }) => theme.colors.neutral200};
`;

const CardFooter = styled(Flex)`
  min-width: 0;
  width: 100%;
`;

const FileTypeIcon = styled(Flex)`
  color: ${({ theme }) => theme.colors.neutral600};
  flex-shrink: 0;
`;

const FileName = styled(TruncatedText)`
  flex: 1;
  min-width: 0;
`;

// The asset filename is its own interactive element: clicking it opens the
// details drawer instead of selecting the card (mirrors the table view).
const NameButton = styled.button`
  display: inline-flex;
  flex: 1;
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

interface AssetCardProps {
  asset: File;
  orderedItemKeys: ItemKey[];
  onAssetItemClick: (assetId: number) => void;
}

const AssetCard = ({ asset, orderedItemKeys, onAssetItemClick }: AssetCardProps) => {
  const { formatMessage } = useIntl();
  const TypeIcon = getAssetIcon(asset.mime, asset.ext);
  const subtitle = getAssetSubtitle(asset);
  const { isMovePending } = useAssetsDndOptional() ?? { isMovePending: false };
  const { attributes, listeners, setNodeRef, isDragging, dragData, dragStyle, dragHandle } =
    useFileDraggable(asset);
  const { isSelected, toggle, selectRange, getSelectability } = useAssetSelection();
  const { showItemActions } = useListSettings();
  const busyMessage = useBusyAssetsOptional()?.getBusyMessage(asset.id) ?? null;
  const openContextMenu = useItemContextMenuTrigger();

  const key = assetKey(asset.id);
  const selected = isSelected(key);
  const selectability = getSelectability(key);

  // Plain click opens the asset details; pointer selection lives on the
  // checkbox only. Modifier clicks keep the selection semantics: shift selects
  // a range, cmd/ctrl toggles.
  //
  // The containment guard on this and the handler below is what keeps the
  // actions menu's portaled dialogs — React children of this card — from
  // opening the details drawer or toggling the selection.
  const handleCardClick = (e: React.MouseEvent) => {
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

  // Space toggles selection (additive), Enter opens the details drawer.
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isEventFromWithin(e) || isFromReorderHandle(e)) {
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

  // Same semantics as the table's row checkbox: Shift extends the range,
  // otherwise a plain additive toggle. Never bubbles into the card click.
  const handleCheckboxClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.shiftKey) {
      selectRange(orderedItemKeys, key);
    } else {
      toggle(key);
    }
  };

  return (
    <StyledCard
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      {...ASSET_DETAILS_TRIGGER_PROPS}
      $isDragging={isDragging}
      $isMovePending={isMovePending}
      $isBusy={busyMessage !== null}
      $isSelected={selected}
      $isUnselectable={selectability === 'disabled'}
      style={dragStyle}
      tabIndex={0}
      role="listitem"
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
      onClick={handleCardClick}
      onKeyDown={handleKeyDown}
      onPointerDown={(e: React.PointerEvent) => {
        if (isEventFromWithin(e)) {
          listeners?.onPointerDown?.(e);
        }
      }}
    >
      <StyledCardHeader>
        {selectability !== 'hidden' && (
          <CheckboxOverlay
            {...ASSET_ITEM_CONTROL_PROPS}
            onKeyDown={(e: React.KeyboardEvent) => e.stopPropagation()}
          >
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
          </CheckboxOverlay>
        )}
        <AssetPreview asset={asset} />
        {/* The header is the card's only positioned ancestor, and it's the part
            worth covering — the footer keeps the name legible while the preview
            is mid-replace. Below the checkbox overlay (z-index 1) would hide
            the spinner, so it sits above it. */}
        {busyMessage !== null ? <BusyOverlay zIndex={2}>{busyMessage}</BusyOverlay> : null}
      </StyledCardHeader>
      <CardBody>
        <CardFooter alignItems="center" gap={2}>
          {/* The grip takes the type icon's place: the preview above already
              shows what the asset is. */}
          {dragHandle ? (
            <ReorderHandle name={asset.name} handle={dragHandle} />
          ) : (
            <FileTypeIcon>
              <TypeIcon width={20} height={20} />
            </FileTypeIcon>
          )}
          {/* The subtitle sits outside the button so the button's name stays the
              asset's name alone. */}
          <Flex direction="column" alignItems="stretch" flex={1} minWidth={0}>
            <Flex alignItems="center" minWidth={0}>
              <NameButton type="button" onClick={handleNameClick}>
                <FileName textColor="primary800">{asset.name}</FileName>
              </NameButton>
              <ReadOnlyIndicator readOnly={asset.readOnly} reason={asset.readOnlyReason} />
              <ItemBadges kind="file" item={asset} />
            </Flex>
            {subtitle && (
              <Typography variant="pi" textColor="neutral600" ellipsis>
                {subtitle}
              </Typography>
            )}
          </Flex>
          {showItemActions && (
            <Flex
              {...ASSET_ITEM_CONTROL_PROPS}
              onClick={stopCardEvent}
              onKeyDown={stopCardEvent}
              onPointerDown={stopCardEvent}
            >
              <AssetActionsMenu asset={asset} dragData={dragData} />
            </Flex>
          )}
        </CardFooter>
      </CardBody>
    </StyledCard>
  );
};

/* -------------------------------------------------------------------------------------------------
 * AssetsGrid
 * -----------------------------------------------------------------------------------------------*/

interface GridSectionProps {
  title: string;
  /** Sits at the end of the heading row. */
  action?: React.ReactNode;
  children: React.ReactNode;
}

// Headings sit outside the `role="list"` grid: a list may only contain items.
const GridSection = ({ title, action, children }: GridSectionProps) => (
  <Flex tag="section" direction="column" alignItems="stretch" gap={4}>
    <Flex justifyContent="space-between" alignItems="center" gap={4}>
      <Typography variant="delta" tag="h3">
        {title}
      </Typography>
      {action}
    </Flex>
    <ItemsGrid role="list">{children}</ItemsGrid>
  </Flex>
);

/**
 * The grid's counterpart of the table's header checkbox: selects the loaded
 * assets that can be selected, or un-selects them when they all are.
 */
const GridSelectAll = ({ assets }: { assets: File[] }) => {
  const { formatMessage } = useIntl();
  const { selectedKeys, selectAll, deselectAll, getSelectability } = useAssetSelection();
  const { trackUsage } = useTracking();

  const selectableKeys = assets
    .map((asset) => assetKey(asset.id))
    .filter((key) => getSelectability(key) === 'enabled');
  const { allSelected, isIndeterminate } = getSelectAllState(selectedKeys, selectableKeys);

  const handleChange = () => {
    if (allSelected) {
      deselectAll(selectableKeys);
    } else {
      trackUsage('didSelectAllMediaLibraryElements');
      selectAll(selectableKeys);
    }
  };

  return (
    <Checkbox
      checked={isIndeterminate ? 'indeterminate' : allSelected}
      disabled={selectableKeys.length === 0}
      onCheckedChange={handleChange}
    >
      {formatMessage({
        id: getTranslationKey('list.table.header.select-all'),
        defaultMessage: 'Select all',
      })}
    </Checkbox>
  );
};

interface AssetsGridProps {
  assets: File[];
  /** Shown in the "Assets (n)" heading; falls back to the loaded count. */
  assetsTotal?: number;
  folders?: Folder[];
  /** Keys of the rendered items, in render order. Owned by the view. */
  renderedKeys?: ItemKey[];
  onAssetItemClick: (assetId: number) => void;
}

export const AssetsGrid = ({
  assets,
  assetsTotal,
  folders = EMPTY_FOLDERS,
  renderedKeys,
  onAssetItemClick,
}: AssetsGridProps) => {
  const { formatMessage } = useIntl();
  const { showSectionHeadings, showGridSelectAll } = useListSettings();
  const { isEnabled, canSelectAll } = useAssetSelection();
  const totalItems = folders.length + assets.length;

  // Render order: folders always on top in the grid (mixing is table-only) —
  // range selection follows it.
  const orderedItemKeys: ItemKey[] = renderedKeys ?? buildRenderedKeys({ folders, assets });

  // The empty state is owned by the page (`AssetsView` renders `EmptyState`) — an
  // empty grid renders nothing at all.
  if (totalItems === 0) {
    return null;
  }

  const folderCards = folders.map((folder) => (
    <FolderCard folder={folder} orderedItemKeys={orderedItemKeys} key={`folder-${folder.id}`} />
  ));
  const assetCards = assets.map((asset) => (
    <Flex key={asset.id} direction="column" alignItems="stretch">
      <AssetCard
        asset={asset}
        orderedItemKeys={orderedItemKeys}
        onAssetItemClick={onAssetItemClick}
      />
    </Flex>
  ));

  if (showSectionHeadings) {
    return (
      <Flex direction="column" alignItems="stretch" gap={6} data-testid="assets-grid">
        {folders.length > 0 && (
          <GridSection
            title={formatMessage(
              { id: getTranslationKey('list.folders.title'), defaultMessage: 'Folders ({count})' },
              { count: folders.length }
            )}
          >
            {folderCards}
          </GridSection>
        )}
        {folders.length > 0 && assets.length > 0 && <Divider />}
        {assets.length > 0 && (
          <GridSection
            title={formatMessage(
              { id: getTranslationKey('list.assets.title'), defaultMessage: 'Assets ({count})' },
              { count: assetsTotal ?? assets.length }
            )}
            action={
              showGridSelectAll && isEnabled && canSelectAll ? (
                <GridSelectAll assets={assets} />
              ) : undefined
            }
          >
            {assetCards}
          </GridSection>
        )}
      </Flex>
    );
  }

  return (
    <ItemsGrid role="list" data-testid="assets-grid">
      {folders.length > 0 && (
        <FoldersRow>
          <ItemsGrid>{folderCards}</ItemsGrid>
        </FoldersRow>
      )}
      {assetCards}
    </ItemsGrid>
  );
};
