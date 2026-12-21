import { userEvent } from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor } from '@tests/utils';

import { AssetsGrid } from '../components/AssetsGrid';
import { BulkActionsBar } from '../components/BulkActionsBar';
import { addItemBadge, type ItemBadgeProps } from '../components/ItemBadges';
import { ASSET_DETAILS_TRIGGER_SELECTOR, ASSET_ITEM_CONTROL_SELECTOR } from '../constants';
import { AssetSelectionProvider } from '../hooks/useAssetSelection';

const mockNavigateToFolder = jest.fn();

jest.mock('../hooks/useFolderNavigation', () => ({
  useFolderNavigation: () => ({
    currentFolderId: null,
    navigateToFolder: mockNavigateToFolder,
  }),
}));

jest.mock('../components/Dnd/useAssetDnd', () => ({
  useFileDraggable: (asset: { id: number; name: string }) => ({
    attributes: {},
    listeners: {},
    setNodeRef: jest.fn(),
    isDragging: false,
    dragData: { kind: 'file', id: asset.id, name: asset.name, folderId: null },
  }),
  useFolderDraggableDroppable: (folder: { id: number; name: string }) => ({
    dragData: { kind: 'folder', id: folder.id, name: folder.name, parentId: null },
    draggable: {
      attributes: {},
      listeners: {},
      setNodeRef: jest.fn(),
      isDragging: false,
    },
    droppable: { setNodeRef: jest.fn() },
    showValidDropHighlight: false,
    showInvalidDropCursor: false,
  }),
}));

jest.mock('@strapi/icons', () => ({
  ...jest.requireActual('@strapi/icons'),
  File: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-file">
      <title>File</title>
    </svg>
  ),
  FileCsv: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-file-csv">
      <title>FileCsv</title>
    </svg>
  ),
  FilePdf: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-file-pdf">
      <title>FilePdf</title>
    </svg>
  ),
  FileXls: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-file-xls">
      <title>FileXls</title>
    </svg>
  ),
  FileZip: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-file-zip">
      <title>FileZip</title>
    </svg>
  ),
  Image: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-image">
      <title>Image</title>
    </svg>
  ),
  Images: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-images">
      <title>Images</title>
    </svg>
  ),
  Play: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-play">
      <title>Play</title>
    </svg>
  ),
  Headphones: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-headphones">
      <title>Headphones</title>
    </svg>
  ),
  Monitor: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-monitor">
      <title>Monitor</title>
    </svg>
  ),
  More: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-more">
      <title>More</title>
    </svg>
  ),
  VolumeUp: (props: React.SVGProps<SVGSVGElement>) => (
    <svg {...props} data-testid="icon-volume-up">
      <title>VolumeUp</title>
    </svg>
  ),
}));

import type { File } from '../../../../../shared/contracts/files';
import type { Folder } from '../../../../../shared/contracts/folders';

const createMockAsset = (id: number, name: string, mime = 'image/png', ext = '.png'): File => ({
  id,
  name,
  hash: `hash_${id}`,
  alternativeText: `Alt text for ${name}`,
  ext,
  mime,
  url: `http://example.com/${name}`,
  formats: { thumbnail: { url: `http://example.com/thumb_${name}` } },
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
});

const createMockFormat = (url: string, width = 500, height = 500) => ({
  name: url,
  hash: url,
  ext: '.jpg',
  mime: 'image/jpeg',
  path: null,
  width,
  height,
  size: 10,
  sizeInBytes: 10240,
  url,
});

const mockAssets: File[] = [
  createMockAsset(1, 'image1.png'),
  createMockAsset(2, 'image2.png'),
  createMockAsset(3, 'image3.png'),
];

const createMockFolder = (id: number, name: string): Folder => ({
  id,
  name,
  pathId: id,
  path: `/${id}`,
  parent: null,
});

interface SetupProps {
  assets?: File[];
  folders?: Folder[];
}

const mockOnAssetItemClick = jest.fn();

const setup = ({ assets = mockAssets, folders }: SetupProps = {}) =>
  render(
    <>
      <AssetsGrid assets={assets} folders={folders} onAssetItemClick={mockOnAssetItemClick} />
      <BulkActionsBar />
    </>,
    { renderOptions: { wrapper: AssetSelectionProvider } }
  );

describe('AssetsGrid', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Card stacking', () => {
    it('keeps the card overlays from painting over the page header', () => {
      setup();

      // The checkbox and busy overlays carry their own z-index. Without a
      // stacking context on the card they compete with the page's sticky header
      // and, being later in document order, win — so a busy card's spinner
      // draws over the header as the card scrolls under it.
      // Reading the compiled CSS: `toHaveStyleRule` is not typed in this suite,
      // and the rule under test is on the styled component rather than an
      // attribute of the rendered node.
      // eslint-disable-next-line testing-library/no-node-access
      const css = Array.from(document.querySelectorAll('style'))
        .map((style) => style.textContent ?? '')
        .join('\n');

      expect(css).toContain('isolation:isolate');
    });
  });

  describe('Plugin badges', () => {
    const DemoBadge = ({ kind, item }: ItemBadgeProps) => (
      <span>{`demo ${kind} ${item.id} ${item.name}`}</span>
    );
    let removeBadge: () => void;

    afterEach(() => {
      removeBadge();
    });

    it('shows the badge right after the read-only lock of asset and folder cards', () => {
      removeBadge = addItemBadge({ pluginId: 'demo', Component: DemoBadge });

      setup({
        assets: [{ ...createMockAsset(1, 'image1.png'), readOnly: true }],
        folders: [{ ...createMockFolder(7, 'Archive'), readOnly: true }],
      });

      const [folderLock, assetLock] = screen.getAllByRole('img', { name: 'Read-only' });
      // The lock has no wrapper of its own to query, so the test walks to the badge's sibling
      /* eslint-disable testing-library/no-node-access */
      expect(screen.getByText('demo file 1 image1.png').previousElementSibling).toContainElement(
        assetLock
      );
      expect(screen.getByText('demo folder 7 Archive').previousElementSibling).toContainElement(
        folderLock
      );
      /* eslint-enable testing-library/no-node-access */
    });

    it('adds nothing after the read-only lock of the cards when the badge renders nothing', () => {
      removeBadge = addItemBadge({ pluginId: 'demo', Component: () => null });

      setup({
        assets: [{ ...createMockAsset(1, 'image1.png'), readOnly: true }],
        folders: [{ ...createMockFolder(7, 'Archive'), readOnly: true }],
      });

      const [folderLock, assetLock] = screen.getAllByRole('img', { name: 'Read-only' });
      /* eslint-disable testing-library/no-node-access */
      expect(assetLock.parentElement?.nextElementSibling).toBeNull();
      // The folder actions menu comes next on a folder card
      expect(folderLock.parentElement?.nextElementSibling).toContainElement(
        screen.getAllByRole('button', { name: 'More actions' })[0]
      );
      /* eslint-enable testing-library/no-node-access */
    });
  });

  describe('Grid rendering', () => {
    it('renders asset cards in a grid', () => {
      setup();
      expect(screen.getByText('image1.png')).toBeInTheDocument();
      expect(screen.getByText('image2.png')).toBeInTheDocument();
      expect(screen.getByText('image3.png')).toBeInTheDocument();
    });

    it('renders nothing when no assets and no folders (empty state is owned by the page)', () => {
      setup({ assets: [], folders: [] });
      expect(screen.queryByTestId('assets-grid')).not.toBeInTheDocument();
    });

    it('adds columns on wider viewports instead of stretching the tiles', () => {
      setup();

      // The design system's `Grid.Item` has no breakpoint above `m` (1080px), so the
      // 12-column spans this used to carry held the list at four columns on every wider
      // screen and grew each tile instead. An intrinsic track list has no such ceiling.
      // Reading the compiled CSS for the same reason as the stacking test above.
      // eslint-disable-next-line testing-library/no-node-access
      const css = Array.from(document.querySelectorAll('style'))
        .map((style) => style.textContent ?? '')
        .join('\n');

      expect(css).toContain(
        'grid-template-columns:repeat(auto-fill, minmax(min(240px, 100%), 1fr))'
      );
    });

    // The page's background context menu reads this attribute to tell an item
    // apart from empty space — see MainAreaContextMenu.
    it('opts every card out of the background context menu', () => {
      setup({ assets: [mockAssets[0]], folders: [createMockFolder(1, 'Photos')] });

      const cards = screen.getAllByRole('listitem');

      expect(cards).toHaveLength(2);
      cards.forEach((card) => expect(card).toHaveAttribute('data-native-context-menu'));
    });

    // Folder cards are deliberately unmarked: opening a folder should close
    // the drawer, not switch it.
    // The drawer keeps itself open for a press that switches it, so the card's
    // own controls have to be distinguishable from the rest of the card.
    it("marks the asset card's own controls as item-scoped", async () => {
      setup({ assets: [createMockAsset(7, 'photo.png')] });

      const checkbox = await screen.findByRole('checkbox', { name: 'Select photo.png' });
      const actions = await screen.findAllByRole('button', { name: 'More actions' });

      /* eslint-disable testing-library/no-node-access */
      expect(checkbox.closest(ASSET_ITEM_CONTROL_SELECTOR)).not.toBeNull();
      expect(actions[0].closest(ASSET_ITEM_CONTROL_SELECTOR)).not.toBeNull();

      const card = checkbox.closest(ASSET_DETAILS_TRIGGER_SELECTOR);
      expect(card).not.toBeNull();
      expect(card?.matches(ASSET_ITEM_CONTROL_SELECTOR)).toBe(false);
      /* eslint-enable testing-library/no-node-access */
    });

    it('marks asset cards — and only asset cards — as asset details triggers', () => {
      setup({
        assets: [createMockAsset(7, 'photo.png')],
        folders: [createMockFolder(5, 'Photos')],
      });

      const [folderCard, assetCard] = screen.getAllByRole('listitem');

      expect(assetCard).toHaveAttribute('data-asset-details-trigger');
      expect(folderCard).not.toHaveAttribute('data-asset-details-trigger');
    });
  });

  describe('AssetCard', () => {
    describe('Image assets', () => {
      it('renders image preview for image/jpeg', () => {
        setup({ assets: [createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg')] });
        const img = screen.getByRole('img');
        expect(img).toHaveAttribute('alt', 'Alt text for test.jpg');
      });

      it('renders presentational image when alternativeText is not provided', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.alternativeText = null;
        setup({ assets: [asset] });

        const img = screen.getByRole('presentation');
        expect(img).toHaveAttribute('alt', '');
      });

      it('renders image preview for image/png', () => {
        setup({ assets: [createMockAsset(1, 'test.png', 'image/png', '.png')] });
        expect(screen.getByRole('img')).toBeInTheDocument();
      });

      it('uses thumbnail format url when available', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.formats = { thumbnail: { url: '/uploads/thumb.jpg' } };
        setup({ assets: [asset] });
        expect(screen.getByRole('img')).toBeInTheDocument();
      });

      it('falls back to original url when no thumbnail', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.formats = null;
        setup({ assets: [asset] });
        expect(screen.getByRole('img')).toBeInTheDocument();
      });

      it('describes each format by the tile width it fills, so the browser can pick small', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.formats = {
          thumbnail: createMockFormat('/uploads/thumb_test.jpg', 245, 156),
          small: createMockFormat('/uploads/small_test.jpg', 500, 318),
        };
        setup({ assets: [asset] });

        const img = screen.getByRole('img');
        expect(img).toHaveAttribute('src', expect.stringContaining('/uploads/thumb_test.jpg'));
        expect(img).toHaveAttribute(
          'srcset',
          expect.stringMatching(
            /^\S*\/uploads\/thumb_test\.jpg\S* 294w, \S*\/uploads\/small_test\.jpg\S* 600w$/
          )
        );
        expect(img).toHaveAttribute('sizes', '240px');
      });

      it('limits a portrait thumbnail to the width it fills under object-fit: cover', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.formats = {
          thumbnail: createMockFormat('/uploads/thumb_test.jpg', 104, 156),
          small: createMockFormat('/uploads/small_test.jpg', 333, 500),
        };
        setup({ assets: [asset] });

        const srcset = screen.getByRole('img').getAttribute('srcset') ?? '';
        expect(srcset).toMatch(/thumb_test\.jpg\S* 124w, /);
        expect(srcset).toMatch(/small_test\.jpg\S* 399w$/);
      });

      it('limits a format by its height when it is wider than the 16:10 tile', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.formats = {
          thumbnail: createMockFormat('/uploads/thumb_test.jpg', 245, 100),
          small: createMockFormat('/uploads/small_test.jpg', 500, 204),
        };
        setup({ assets: [asset] });

        const srcset = screen.getByRole('img').getAttribute('srcset') ?? '';
        expect(srcset).toMatch(/thumb_test\.jpg\S* 192w, /);
        expect(srcset).toMatch(/small_test\.jpg\S* 391w$/);
      });

      it('lets a 4:3 thumbnail count as filling the narrowest tile on 1x screens', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.formats = {
          thumbnail: createMockFormat('/uploads/thumb_test.jpg', 208, 156),
          small: createMockFormat('/uploads/small_test.jpg', 500, 375),
        };
        setup({ assets: [asset] });

        const img = screen.getByRole('img');
        // 208px stretched to 240px is within the tolerance: 208 * 1.2 = 249 ≥ 240.
        expect(img).toHaveAttribute('srcset', expect.stringMatching(/thumb_test\.jpg\S* 249w, /));
        expect(img).toHaveAttribute('sizes', '240px');
      });

      it('falls back to small as the 2x candidate when the formats have no dimensions', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.formats = {
          thumbnail: { url: '/uploads/thumb_test.jpg' },
          small: { url: '/uploads/small_test.jpg' },
        };
        setup({ assets: [asset] });

        const img = screen.getByRole('img');
        expect(img).toHaveAttribute(
          'srcset',
          expect.stringMatching(/\/uploads\/small_test\.jpg\S* 2x$/)
        );
        expect(img).not.toHaveAttribute('sizes');
      });

      it('does not set srcset when small fills no wider a tile than the thumbnail', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.formats = {
          thumbnail: createMockFormat('/uploads/thumb_test.jpg', 245, 156),
          small: createMockFormat('/uploads/small_test.jpg', 245, 156),
        };
        setup({ assets: [asset] });

        const img = screen.getByRole('img');
        expect(img).not.toHaveAttribute('srcset');
        expect(img).not.toHaveAttribute('sizes');
      });

      it('does not set srcset when the small format was not generated', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.formats = { thumbnail: { url: '/uploads/thumb_test.jpg' } };
        setup({ assets: [asset] });

        expect(screen.getByRole('img')).not.toHaveAttribute('srcset');
      });

      it('does not set srcset when there is no thumbnail, as the original is already the largest', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.formats = { small: createMockFormat('/uploads/small_test.jpg') };
        setup({ assets: [asset] });

        expect(screen.getByRole('img')).not.toHaveAttribute('srcset');
      });

      it('cache-busts the small candidate too, but not when the URL is signed', () => {
        const asset = {
          ...createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg'),
          formats: {
            thumbnail: createMockFormat('/uploads/thumb_test.jpg', 245, 156),
            small: createMockFormat('/uploads/small_test.jpg', 500, 318),
          },
          updatedAt: '2024-05-06T00:00:00.000Z',
        };
        const version = `v=${new Date(asset.updatedAt).getTime()}`;

        const { unmount } = setup({ assets: [asset] });
        expect(screen.getByRole('img')).toHaveAttribute('srcset', expect.stringContaining(version));
        unmount();

        setup({ assets: [{ ...asset, isUrlSigned: true }] });
        expect(screen.getByRole('img')).toHaveAttribute(
          'srcset',
          expect.not.stringContaining('v=')
        );
      });

      it('cache-busts the thumbnail with updatedAt so a replaced image refetches', () => {
        const asset = createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg');
        asset.updatedAt = '2024-05-06T00:00:00.000Z';
        setup({ assets: [asset] });

        const src = screen.getByRole('img').getAttribute('src') ?? '';
        expect(src).toContain(`v=${new Date(asset.updatedAt).getTime()}`);
      });

      it('omits the cache-buster on signed URLs (an extra param breaks the signature)', () => {
        const asset = {
          ...createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg'),
          isUrlSigned: true,
          updatedAt: '2024-05-06T00:00:00.000Z',
        };
        setup({ assets: [asset] });

        expect(screen.getByRole('img').getAttribute('src') ?? '').not.toContain('v=');
      });

      it('loads signed remote thumbnails with crossOrigin="anonymous" (#26581)', () => {
        const asset = {
          ...createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg'),
          isUrlSigned: true,
        };
        setup({ assets: [asset] });
        expect(screen.getByRole('img')).toHaveAttribute('crossorigin', 'anonymous');
      });

      it('does not set crossOrigin for unsigned remote assets (#26581 regression)', () => {
        // Public/unsigned remote thumbnails are cache-busted, so they must
        // render without requiring a bucket CORS rule.
        const asset = {
          ...createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg'),
          isUrlSigned: false,
        };
        setup({ assets: [asset] });
        expect(screen.getByRole('img')).not.toHaveAttribute('crossorigin');
      });

      it('does not set crossOrigin for local assets', () => {
        const asset = {
          ...createMockAsset(1, 'test.jpg', 'image/jpeg', '.jpg'),
          isLocal: true,
          isUrlSigned: true,
        };
        setup({ assets: [asset] });
        expect(screen.getByRole('img')).not.toHaveAttribute('crossorigin');
      });
    });

    describe('renders cards for all media types', () => {
      it.each([
        ['video/mp4', '.mp4', 'video.mp4'],
        ['video/webm', '.webm', 'video.webm'],
        ['audio/mp3', '.mp3', 'audio.mp3'],
        ['audio/wav', '.wav', 'audio.wav'],
        ['application/pdf', '.pdf', 'doc.pdf'],
        ['text/csv', '.csv', 'data.csv'],
        ['application/vnd.ms-excel', '.xls', 'spreadsheet.xls'],
        ['application/zip', '.zip', 'archive.zip'],
        ['application/octet-stream', '.bin', 'file.bin'],
      ])('renders card for %s files', (mime, ext, filename) => {
        setup({ assets: [createMockAsset(1, filename, mime, ext)] });
        expect(screen.getByText(filename)).toBeInTheDocument();
      });
    });

    describe('Media type icons', () => {
      it('renders Image icon for image assets', () => {
        setup({ assets: [createMockAsset(1, 'photo.jpg', 'image/jpeg', '.jpg')] });
        expect(screen.getByTestId('icon-image')).toBeInTheDocument();
        expect(screen.getByRole('img')).toBeInTheDocument(); // actual thumbnail
      });

      it('renders Play icon for video assets', () => {
        setup({ assets: [createMockAsset(1, 'video.mp4', 'video/mp4', '.mp4')] });
        expect(screen.getAllByTestId('icon-play')).toHaveLength(2); // preview + footer
      });

      it('renders Headphones icon for audio assets', () => {
        setup({ assets: [createMockAsset(1, 'audio.mp3', 'audio/mp3', '.mp3')] });
        expect(screen.getAllByTestId('icon-headphones')).toHaveLength(2);
      });

      it('renders FilePdf icon for PDF documents', () => {
        setup({ assets: [createMockAsset(1, 'doc.pdf', 'application/pdf', '.pdf')] });
        expect(screen.getAllByTestId('icon-file-pdf')).toHaveLength(2);
      });

      it('renders FileCsv icon for CSV files', () => {
        setup({ assets: [createMockAsset(1, 'data.csv', 'text/csv', '.csv')] });
        expect(screen.getAllByTestId('icon-file-csv')).toHaveLength(2);
      });

      it('renders FileXls icon for Excel files', () => {
        setup({ assets: [createMockAsset(1, 'sheet.xls', 'application/vnd.ms-excel', '.xls')] });
        expect(screen.getAllByTestId('icon-file-xls')).toHaveLength(2);
      });

      it('renders FileZip icon for ZIP archives', () => {
        setup({ assets: [createMockAsset(1, 'archive.zip', 'application/zip', '.zip')] });
        expect(screen.getAllByTestId('icon-file-zip')).toHaveLength(2);
      });

      it('renders generic File icon for unknown document types', () => {
        setup({ assets: [createMockAsset(1, 'file.bin', 'application/octet-stream', '.bin')] });
        expect(screen.getAllByTestId('icon-file')).toHaveLength(2);
      });
    });

    describe('More actions button', () => {
      it('renders more actions button for each card', () => {
        setup({ assets: [createMockAsset(1, 'test.png')] });
        expect(screen.getByRole('button', { name: 'More actions' })).toBeInTheDocument();
      });

      it('opens the asset actions menu without opening the details drawer', async () => {
        const user = userEvent.setup();
        setup({ assets: [createMockAsset(1, 'test.png')] });

        await user.click(screen.getByRole('button', { name: 'More actions' }));

        expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
        expect(mockOnAssetItemClick).not.toHaveBeenCalled();
      });

      it('does not open the details drawer when the menu trigger is reached by keyboard', async () => {
        const user = userEvent.setup();
        setup({ assets: [createMockAsset(1, 'test.png')] });

        screen.getByRole('button', { name: 'More actions' }).focus();
        await user.keyboard('{Enter}');

        expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
        expect(mockOnAssetItemClick).not.toHaveBeenCalled();
      });
    });

    describe('Subtitle', () => {
      it('shows the type, dimensions and size of an image under its name', () => {
        setup({
          assets: [{ ...createMockAsset(1, 'photo.png'), width: 2500, height: 3209, size: 2300 }],
        });
        expect(screen.getByText('PNG - 2500×3209 - 2.3MB')).toBeInTheDocument();
      });

      it('shows the type and size of an asset without dimensions', () => {
        setup({
          assets: [{ ...createMockAsset(1, 'doc.pdf', 'application/pdf', '.pdf'), size: 120 }],
        });
        expect(screen.getByText('PDF - 120.0KB')).toBeInTheDocument();
      });

      it('keeps the subtitle out of the name button', () => {
        setup({ assets: [{ ...createMockAsset(1, 'photo.png'), size: 2300 }] });
        expect(screen.getByRole('button', { name: 'photo.png' })).toBeInTheDocument();
        expect(screen.getByText('PNG - 2.3MB')).toBeInTheDocument();
      });

      it('renders no subtitle when nothing is known about the file', () => {
        const asset = createMockAsset(1, 'file', 'application/octet-stream', '');
        asset.ext = undefined;
        setup({ assets: [asset] });
        expect(screen.queryByText(/ - |KB|×/)).not.toBeInTheDocument();
      });
    });

    describe('Edge cases', () => {
      it('handles missing mime type', () => {
        const asset = createMockAsset(1, 'file.txt', '', '.txt');
        asset.mime = undefined;
        setup({ assets: [asset] });
        expect(screen.getByText('file.txt')).toBeInTheDocument();
      });

      it('handles missing extension', () => {
        const asset = createMockAsset(1, 'file', 'application/octet-stream', '');
        asset.ext = undefined;
        setup({ assets: [asset] });
        expect(screen.getByText('file')).toBeInTheDocument();
      });
    });
  });

  describe('Folder items', () => {
    it('renders folder items above asset cards', () => {
      const folders = [createMockFolder(1, 'Photos'), createMockFolder(2, 'Documents')];
      setup({ folders, assets: mockAssets });

      expect(screen.getByText('Photos')).toBeInTheDocument();
      expect(screen.getByText('Documents')).toBeInTheDocument();
      expect(screen.getByText('image1.png')).toBeInTheDocument();
    });

    it('calls navigateToFolder when a folder item is clicked', async () => {
      const user = userEvent.setup();
      const folders = [createMockFolder(1, 'Photos')];
      setup({ folders, assets: [] });

      await user.click(screen.getByText('Photos'));

      expect(mockNavigateToFolder).toHaveBeenCalledTimes(1);
      expect(mockNavigateToFolder).toHaveBeenCalledWith(folders[0]);
    });

    it('renders only folder items when there are no assets', () => {
      const folders = [createMockFolder(1, 'Photos')];
      setup({ folders, assets: [] });

      expect(screen.getByText('Photos')).toBeInTheDocument();
    });

    it('opens the folder actions menu without navigating into the folder', async () => {
      const { user } = setup({ folders: [createMockFolder(1, 'Photos')], assets: [] });

      await user.click(screen.getByRole('button', { name: 'More actions' }));

      expect(screen.getByRole('menuitem', { name: 'Copy link to folder' })).toBeInTheDocument();
      expect(mockNavigateToFolder).not.toHaveBeenCalled();
    });

    it('opens the folder actions menu with Enter without navigating into the folder', async () => {
      const { user } = setup({ folders: [createMockFolder(1, 'Photos')], assets: [] });

      // The card handles Enter as "open this folder", so the trigger has to
      // swallow the keydown as well as the click.
      screen.getByRole('button', { name: 'More actions' }).focus();
      await user.keyboard('{Enter}');

      expect(screen.getByRole('menuitem', { name: 'Copy link to folder' })).toBeInTheDocument();
      expect(mockNavigateToFolder).not.toHaveBeenCalled();
    });
  });

  // The dialogs the actions menu opens are portaled to the body but are React
  // children of the card, so the card's handlers see their events. The shield
  // the menu's wrapper puts up must therefore be scoped to its own DOM subtree —
  // `stopPropagation` would kill the native event before it reaches `document`,
  // where Radix listens in order to dismiss its layers.
  describe('Asset actions menu dismissal', () => {
    const setupAssetCard = () => setup({ assets: [createMockAsset(7, 'photo.png')], folders: [] });

    const openMoveDialog = async (user: ReturnType<typeof setupAssetCard>['user']) => {
      await user.click(screen.getByRole('button', { name: 'More actions' }));
      await user.click(screen.getByRole('menuitem', { name: 'Move to folder' }));
      expect(await screen.findByText('Move elements to')).toBeInTheDocument();
    };

    // `disableOutsidePointerEvents` puts `pointer-events: none` on the body, so
    // user-event refuses to click there — the document element is where a real
    // browser lands the click anyway. Radix attaches its document listener on a
    // `setTimeout(…, 0)` once the layer mounts, so let that land first.
    const pointerDownOutside = async () => {
      await act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      });

      fireEvent.pointerDown(document.documentElement);
    };

    it('closes the Location select, then the dialog, on successive outside clicks', async () => {
      const { user } = setupAssetCard();

      await openMoveDialog(user);
      await user.click(await screen.findByRole('combobox'));

      const options = screen.getAllByRole('option');
      expect(options.length).toBeGreaterThan(0);

      fireEvent.pointerDown(options[0]);
      await pointerDownOutside();

      await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0));
      expect(screen.getByText('Move elements to')).toBeInTheDocument();

      await pointerDownOutside();

      await waitFor(() => expect(screen.queryByText('Move elements to')).not.toBeInTheDocument());
      expect(mockOnAssetItemClick).not.toHaveBeenCalled();
    });

    it('does not open the details drawer when the open dialog is clicked', async () => {
      const { user } = setupAssetCard();

      await openMoveDialog(user);
      await user.click(screen.getByText('Location'));

      expect(mockOnAssetItemClick).not.toHaveBeenCalled();
    });
  });

  describe('Folder actions menu dismissal', () => {
    // Folder 5 sits outside the default `/upload/folder-structure` fixture, so
    // the move dialog has somewhere to offer moving it to.
    const setupFolderCard = () => setup({ folders: [createMockFolder(5, 'Photos')], assets: [] });

    const openMoveDialog = async (user: ReturnType<typeof setupFolderCard>['user']) => {
      await user.click(screen.getByRole('button', { name: 'More actions' }));
      await user.click(screen.getByRole('menuitem', { name: 'Move to folder' }));
      expect(await screen.findByText('Move elements to')).toBeInTheDocument();
    };

    // `disableOutsidePointerEvents` puts `pointer-events: none` on the body, so
    // user-event refuses to click there — the document element is where a real
    // browser lands the click anyway. Radix attaches its document listener on a
    // `setTimeout(…, 0)` once the layer mounts, so let that land first.
    const pointerDownOutside = async () => {
      await act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      });

      fireEvent.pointerDown(document.documentElement);
    };

    it('closes the Location select, then the dialog, on successive outside clicks', async () => {
      const { user } = setupFolderCard();

      await openMoveDialog(user);
      await user.click(await screen.findByRole('combobox'));

      const options = screen.getAllByRole('option');
      expect(options.length).toBeGreaterThan(0);

      // A pointerdown inside the listbox used to leave Radix's "the pointer is
      // inside my layer" flag stuck, so the next outside click was swallowed.
      fireEvent.pointerDown(options[0]);
      await pointerDownOutside();

      await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0));
      expect(screen.getByText('Move elements to')).toBeInTheDocument();

      await pointerDownOutside();

      await waitFor(() => expect(screen.queryByText('Move elements to')).not.toBeInTheDocument());
      expect(mockNavigateToFolder).not.toHaveBeenCalled();
    });

    it('closes the Location select on Escape', async () => {
      const { user } = setupFolderCard();

      await openMoveDialog(user);
      await user.click(await screen.findByRole('combobox'));
      expect(screen.getAllByRole('option').length).toBeGreaterThan(0);

      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0));
      expect(screen.getByText('Move elements to')).toBeInTheDocument();
    });

    it('does not navigate into the folder when the open dialog is clicked', async () => {
      const { user } = setupFolderCard();

      await openMoveDialog(user);
      await user.click(screen.getByText('Location'));

      expect(mockNavigateToFolder).not.toHaveBeenCalled();
    });
  });

  describe('Selection', () => {
    it('hides all card checkboxes without assets.update', async () => {
      render(
        <>
          <AssetsGrid
            assets={mockAssets}
            folders={[createMockFolder(1, 'Photos')]}
            onAssetItemClick={mockOnAssetItemClick}
          />
          <BulkActionsBar />
        </>,
        {
          renderOptions: { wrapper: AssetSelectionProvider },
          providerOptions: {
            permissions: (defaults: Array<{ action: string }>) =>
              defaults.filter((permission) => permission.action !== 'plugin::upload.assets.update'),
          },
        }
      );

      expect(await screen.findByText('image1.png')).toBeInTheDocument();
      await waitFor(() => {
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      });
    });

    it('opens the asset details on plain card click (no selection)', async () => {
      const { user } = setup();
      const cards = screen.getAllByRole('listitem');

      await user.click(cards[0]);

      expect(mockOnAssetItemClick).toHaveBeenCalledWith(1);
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
    });

    it('adds to the selection with Cmd/Ctrl+click', async () => {
      const { user } = setup();
      const cards = screen.getAllByRole('listitem');

      await user.keyboard('{Meta>}');
      await user.click(cards[0]);
      await user.click(cards[1]);
      await user.keyboard('{/Meta}');

      expect(screen.getByText('2 items selected')).toBeInTheDocument();
      expect(mockOnAssetItemClick).not.toHaveBeenCalled();
    });

    it('selects a contiguous range with Shift+click from a checkbox anchor', async () => {
      const { user } = setup();
      const cards = screen.getAllByRole('listitem');

      await user.click(await screen.findByRole('checkbox', { name: 'Select image1.png' }));
      await user.keyboard('{Shift>}');
      await user.click(cards[2]);
      await user.keyboard('{/Shift}');

      expect(screen.getByText('3 items selected')).toBeInTheDocument();
    });

    it('toggles folder selection via the folder card checkbox', async () => {
      const folders = [createMockFolder(1, 'Photos')];
      const { user } = setup({ folders, assets: mockAssets });

      await user.click(await screen.findByRole('checkbox', { name: 'Select Photos' }));

      expect(screen.getByText('1 item selected')).toBeInTheDocument();
      expect(mockNavigateToFolder).not.toHaveBeenCalled();

      await user.click(await screen.findByRole('checkbox', { name: 'Select Photos' }));
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
    });

    it('opens details (and does not select) when the filename is clicked', async () => {
      const { user } = setup();

      await user.click(screen.getByRole('button', { name: 'image1.png' }));

      expect(mockOnAssetItemClick).toHaveBeenCalledWith(1);
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
    });

    it('toggles selection additively via the corner checkbox', async () => {
      const { user } = setup();

      await user.click(await screen.findByRole('checkbox', { name: 'Select image1.png' }));
      await user.click(await screen.findByRole('checkbox', { name: 'Select image2.png' }));

      // Checkbox is additive (unlike plain card click, which replaces).
      expect(screen.getByText('2 items selected')).toBeInTheDocument();
      expect(await screen.findByRole('checkbox', { name: 'Select image1.png' })).toBeChecked();
    });

    it('extends the selection range with Shift+click on the corner checkbox', async () => {
      const { user } = setup();

      await user.click(await screen.findByRole('checkbox', { name: 'Select image1.png' }));
      await user.keyboard('{Shift>}');
      await user.click(await screen.findByRole('checkbox', { name: 'Select image3.png' }));
      await user.keyboard('{/Shift}');

      expect(screen.getByText('3 items selected')).toBeInTheDocument();
    });

    it('toggles folder selection with Cmd/Ctrl+click without navigating', async () => {
      const folders = [createMockFolder(1, 'Photos')];
      const { user } = setup({ folders, assets: mockAssets });

      await user.keyboard('{Meta>}');
      await user.click(screen.getByText('Photos'));
      await user.keyboard('{/Meta}');

      expect(mockNavigateToFolder).not.toHaveBeenCalled();
      expect(screen.getByText('1 item selected')).toBeInTheDocument();
    });

    it('selects a contiguous range from a folder anchor with Shift+click', async () => {
      const folders = [createMockFolder(1, 'Photos')];
      const { user } = setup({ folders, assets: mockAssets });

      // Anchor on the folder (Cmd+click), then Shift+click the second asset card:
      // folder + first two assets are selected, without navigating.
      await user.keyboard('{Meta>}');
      await user.click(screen.getByText('Photos'));
      await user.keyboard('{/Meta}');

      const assetCards = screen
        .getAllByRole('listitem')
        .filter((item) => !item.textContent?.includes('Photos'));
      await user.keyboard('{Shift>}');
      await user.click(assetCards[1]);
      await user.keyboard('{/Shift}');

      expect(mockNavigateToFolder).not.toHaveBeenCalled();
      expect(screen.getByText('3 items selected')).toBeInTheDocument();
      expect(await screen.findByRole('checkbox', { name: 'Select image1.png' })).toBeChecked();
      expect(await screen.findByRole('checkbox', { name: 'Select image2.png' })).toBeChecked();
      expect(await screen.findByRole('checkbox', { name: 'Select image3.png' })).not.toBeChecked();
    });
  });
});
