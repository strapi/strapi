/// <reference lib="dom" />
import { expect, type JSHandle, type Locator, type Page } from '@playwright/test';

import { Navigation, Notifications } from '../../components';
import { dispatchDrag, dropFiles, filesDataTransfer } from './drop-files';
import { UploadProgressDialog } from './upload-progress-dialog';

/**
 * Media Library: the assets page (`/admin/plugins/upload`), with its toolbar, the list in grid or
 * table view, the folder tree and the bulk action bar. The details drawer of an asset is
 * `AssetDetailsDrawer`, the upload progress dialog `UploadProgressDialog`.
 */
export class AssetsPage {
  /** The toolbar's `New` button: new folder, file upload, upload from URL. */
  readonly newButton: Locator;

  readonly gridViewButton: Locator;

  readonly tableViewButton: Locator;

  readonly searchBox: Locator;

  /** The "Search all media" switch, shown while searching inside a folder. */
  readonly searchAllSwitch: Locator;

  /** The "N results" count next to the search field. */
  readonly searchResultCount: Locator;

  /** The toolbar's Filter dropdown trigger (shows the applied-filter count). */
  readonly filterMenuTrigger: Locator;

  /** The toolbar's "Sort: <active>" dropdown trigger. */
  readonly sortMenuTrigger: Locator;

  /** The badges of the applied filters, under the toolbar. */
  readonly filterBadges: Locator;

  /** The floating bar shown while items are selected. */
  readonly bulkActionsBar: Locator;

  /** The `Select all` checkbox of the table header. */
  readonly selectAllCheckbox: Locator;

  /** The "New folder in <folder>" dialog. */
  readonly createFolderDialog: Locator;

  readonly importFromUrlDialog: Locator;

  readonly moveDialog: Locator;

  /** The sidebar folder tree. */
  readonly folderTree: Locator;

  /** The Home row of the folder tree. */
  readonly homeTreeRow: Locator;

  /** The row standing for the hidden folders of a deep branch ("N parent folders"). */
  readonly hiddenAncestorsTreeRow: Locator;

  /** The page heading: "Home (N items)", or the open folder's name. */
  readonly heading: Locator;

  /**
   * The area that takes dropped files. No role or name: the drop zone wraps the whole list.
   * `dropFiles` dispatches the drag events on it.
   */
  readonly dropZone: Locator;

  /** "Drop here to upload to …", shown while files are dragged over the page. */
  readonly dropZoneMessage: Locator;

  /** The preview that follows the pointer while an item is dragged. */
  readonly dragOverlayChip: Locator;

  readonly uploadProgress: UploadProgressDialog;

  /** The confirm dialog of deletes ("Delete 1 item?") and of discarding a dialog's changes. */
  readonly confirmDialog: Locator;

  /** The empty library or folder: "No assets yet", with an `Add assets` button. */
  readonly emptyState: Locator;

  readonly emptyStateDescription: Locator;

  readonly addAssetsButton: Locator;

  /** "No items matched current filters", with a `Clear filters` button. */
  readonly noFilterMatch: Locator;

  readonly clearFiltersButton: Locator;

  /** "No results found": a search that matches nothing. */
  readonly noSearchResults: Locator;

  /** The header breadcrumb of narrow screens, where the folder tree is hidden. */
  readonly breadcrumb: Locator;

  private readonly page: Page;

  private dragged?: JSHandle<DataTransfer>;

  private readonly grid: Locator;

  private readonly table: Locator;

  constructor(page: Page) {
    this.page = page;
    this.newButton = page.getByRole('button', { name: 'New', exact: true });
    this.gridViewButton = page.getByRole('radio', { name: 'Grid view' });
    this.tableViewButton = page.getByRole('radio', { name: 'Table view' });
    this.searchBox = page.getByRole('searchbox', { name: 'Search for an asset' });
    this.searchAllSwitch = page.getByRole('switch', { name: 'Search all media' });
    this.searchResultCount = page.getByText(/^\d+ results?$/);
    this.filterMenuTrigger = page.getByRole('button', { name: /^filter/i });
    this.sortMenuTrigger = page.getByRole('button', { name: /^sort:/i });
    // Badges are pills of text and buttons with no role of their own.
    this.filterBadges = page.getByTestId('filter-badge');
    this.bulkActionsBar = page.getByRole('region', { name: 'Bulk actions' });
    this.selectAllCheckbox = page.getByRole('checkbox', { name: 'Select all' });
    this.createFolderDialog = page.getByRole('dialog', { name: /^New folder in/ });
    this.importFromUrlDialog = page.getByRole('dialog', { name: 'Import from URL' });
    this.moveDialog = page.getByRole('dialog', { name: 'Move elements to' });
    this.folderTree = page.getByRole('navigation', { name: 'Media library folders' });
    this.homeTreeRow = this.folderTree.getByRole('button', { name: 'Home', exact: true });
    this.hiddenAncestorsTreeRow = this.folderTree.getByRole('button', {
      name: /^\d+ parent folders?$/,
    });
    this.heading = page.getByRole('main').getByRole('heading', { level: 1 });
    this.dropZone = page.getByTestId('assets-dropzone');
    this.dropZoneMessage = page.getByText('Drop here to upload to');
    // Rendered in a portal while dragging, with no role.
    this.dragOverlayChip = page.getByTestId('drag-overlay-chip');
    this.uploadProgress = new UploadProgressDialog(page);
    this.confirmDialog = page.getByRole('alertdialog');
    this.emptyState = page.getByText('No assets yet');
    this.emptyStateDescription = page.getByText(
      'Get started by uploading assets or creating a folder.'
    );
    this.addAssetsButton = page.getByRole('button', { name: 'Add assets' });
    this.noFilterMatch = page.getByText('No items matched current filters');
    this.clearFiltersButton = page.getByRole('button', { name: 'Clear filters' });
    this.noSearchResults = page.getByText('No results found');
    this.breadcrumb = page.getByRole('navigation', { name: 'Folder navigation' });
    // The grid view: the folders and the assets, each a `list`. Scoped so a name doesn't match
    // the folder tree.
    this.grid = page.getByTestId('assets-grid');
    this.table = page.getByRole('main').getByRole('grid');
  }

  /**
   * Opens the page by URL. No wait for `New`: a role without `assets.create` never gets it. The
   * test waits for what it acts on first.
   */
  async goto() {
    await this.page.goto('/admin/plugins/upload');
    await expect(this.heading).toBeVisible();
  }

  /** Through the main navigation. */
  async open() {
    await new Navigation(this.page).mainLink('Media Library').click();
    await expect(this.heading).toBeVisible();
  }

  async switchToGridView() {
    await this.gridViewButton.click();
    await expect(this.gridViewButton).toBeChecked();
  }

  async switchToTableView() {
    await this.tableViewButton.click();
    await expect(this.tableViewButton).toBeChecked();
  }

  /* --- Items: assets and folders, in either view ------------------------------------------ */

  /**
   * An asset or folder of the list, by its exact name, in the active view: a card in grid view,
   * a row in table view. Several items can have the same name (uploads of one file).
   */
  item(name: string) {
    const named = this.page.getByText(name, { exact: true });
    return this.grid
      .getByRole('listitem')
      .filter({ has: named })
      .or(this.table.getByRole('row').filter({ has: named }));
  }

  /** A row of the table view, by the exact name of its asset or folder. */
  row(name: string) {
    return this.table.getByRole('row').filter({ has: this.page.getByText(name, { exact: true }) });
  }

  /** A card of the grid view, by the exact name of its asset or folder. */
  card(name: string) {
    return this.grid
      .getByRole('listitem')
      .filter({ has: this.page.getByText(name, { exact: true }) });
  }

  /** An item's selection checkbox: same label for assets and folders, rows and cards. */
  selectionCheckbox(name: string) {
    return this.page.getByRole('checkbox', { name: `Select ${name}`, exact: true });
  }

  /** Toggles an item's selection checkbox (additive). */
  async select(name: string) {
    await this.selectionCheckbox(name).click();
  }

  /** Opens an asset's details drawer, from its card or row. */
  async openAsset(name: string) {
    await this.item(name).click();
  }

  /** Opens a folder of the list. */
  async openFolder(name: string) {
    await this.item(name).getByText(name, { exact: true }).click();
    await expect(this.heading).toContainText(name);
  }

  /** The "More actions" menu of an item. */
  async openItemActions(name: string) {
    await this.item(name).getByRole('button', { name: 'More actions' }).click();
  }

  /**
   * Names of the table rows (folders and assets) in their order, header excluded. Each row's
   * first non-blank text is its name: the cells before it (checkbox, preview) have none.
   */
  async tableRowNames() {
    const rows = this.table.getByRole('row').filter({ hasNot: this.selectAllCheckbox });
    return (await rows.allInnerTexts()).map(
      (text) =>
        text
          .split(/[\t\n]+/)
          .map((part) => part.trim())
          .find(Boolean) ?? ''
    );
  }

  /** The selected-item count shown by the bulk action bar. */
  async selectedCount() {
    const text = await this.bulkActionsBar.getByText(/^\d+ items? selected$/).innerText();
    return Number(text.match(/\d+/)?.[0] ?? 0);
  }

  /* --- New menu: folders, uploads ---------------------------------------------------------- */

  /** The menu of the `New` button. */
  get newMenu() {
    return this.page.getByRole('menu', { name: 'New' });
  }

  async openNewMenu() {
    await this.newButton.click();
    await expect(this.newMenu).toBeVisible();
  }

  /** Closes the `New` menu with Escape: opening it again too soon would toggle it instead. */
  async closeNewMenu() {
    await this.page.keyboard.press('Escape');
    await expect(this.newMenu).toBeHidden();
  }

  newMenuItem(name: 'New folder' | 'File upload' | 'File upload from URL') {
    return this.page.getByRole('menuitem', { name, exact: true });
  }

  async openCreateFolderDialog() {
    await this.openNewMenu();
    await this.newMenuItem('New folder').click();
    await expect(this.createFolderDialog).toBeVisible();
  }

  /** The name field of the create (or rename) folder dialog. */
  get folderNameField() {
    return this.createFolderDialog.getByRole('textbox', { name: 'Folder name' });
  }

  /** The error under the folder name field ("…already exists"). */
  get folderNameError() {
    return this.createFolderDialog.getByText(/already exists/i);
  }

  /** The Cancel button of the create folder dialog. */
  async cancelCreateFolder() {
    await this.createFolderDialog.getByRole('button', { name: 'Cancel' }).click();
  }

  /** Confirms the "You have unsaved changes" prompt of a dialog closed with typed changes. */
  async confirmDiscardChanges() {
    await expect(this.confirmDialog).toContainText('You have unsaved changes');
    await this.confirmDialog.getByRole('button', { name: 'Confirm' }).click();
  }

  /** Confirms the open confirm dialog (a delete). */
  async confirm() {
    await this.confirmDialog.getByRole('button', { name: 'Confirm' }).click();
  }

  /** Cancels the open confirm dialog. */
  async cancelConfirm() {
    await this.confirmDialog.getByRole('button', { name: 'Cancel' }).click();
  }

  /** Submits the create folder dialog. */
  async submitCreateFolder() {
    await this.createFolderDialog.getByRole('button', { name: 'Create folder' }).click();
  }

  /** Creates a folder in the open folder and waits until the list shows it. */
  async createFolder(name: string) {
    await this.openCreateFolderDialog();
    await this.folderNameField.fill(name);
    await this.submitCreateFolder();
    await expect(this.createFolderDialog).toBeHidden();
    // Closed, so a later "Folder has been created" check only sees its own notification.
    await new Notifications(this.page).dismiss('Folder has been created');
    await expect(this.item(name)).toBeVisible();
  }

  /** New > File upload, then the files in the OS file picker. */
  async uploadWithFilePicker(files: string | string[]) {
    await this.openNewMenu();
    const chooser = this.page.waitForEvent('filechooser');
    await this.newMenuItem('File upload').click();
    await (await chooser).setFiles(files);
  }

  /**
   * Resolves once `count` files have been uploaded. The page uploads one file per request, one
   * after the other, so a large batch takes as long as the server needs: start this before the
   * upload and await it before checking the dialog.
   */
  uploadResponses(count: number) {
    let uploaded = 0;
    return this.page.waitForResponse((response) => {
      const request = response.request();
      if (request.method() === 'POST' && response.url().split('?')[0].endsWith('/upload/files')) {
        uploaded += 1;
      }
      return uploaded === count;
    });
  }

  /** New > File upload from URL, then the URLs (one per line). */
  async uploadFromUrl(urls: string | string[]) {
    await this.openNewMenu();
    await this.newMenuItem('File upload from URL').click();
    await expect(this.importFromUrlDialog).toBeVisible();
    await this.importFromUrlDialog
      .getByRole('textbox', { name: 'URL' })
      .fill([urls].flat().join('\n'));
    await this.importFromUrlDialog.getByRole('button', { name: 'Upload' }).click();
  }

  /**
   * Drops files on the page. The drop zone remounts while the list settles after a navigation,
   * which drops a first `dragenter`: drag again until "Drop here to upload to" shows, then drop.
   */
  async uploadWithDragAndDrop(files: string | string[]) {
    await dropFiles(this.page, this.dropZone, files, this.dropZoneMessage);
  }

  /** Drags files over the page without dropping them (no retry): see `dropDraggedFiles`. */
  async dragFilesOver(files: string | string[]) {
    this.dragged = await filesDataTransfer(this.page, files);
    await dispatchDrag(this.dropZone, this.dragged, { drop: false });
  }

  /** Drops the files of `dragFilesOver`. */
  async dropDraggedFiles() {
    if (!this.dragged) {
      throw new Error('No files dragged over the page: call dragFilesOver first.');
    }
    await this.dropZone.dispatchEvent('drop', { dataTransfer: this.dragged });
  }

  /** Scrolls the list with the mouse wheel. */
  async scrollList(deltaY: number) {
    await this.dropZone.hover();
    await this.page.mouse.wheel(0, deltaY);
  }

  /**
   * The height of the sticky header, and of the page that scrolls under it, once the header's
   * transitions are over. Neither has a role or a name: the header is found from the heading.
   */
  async scrollLayout() {
    return this.heading.evaluate(async (heading) => {
      const transitions = document.getAnimations().filter((a) => a instanceof CSSTransition);
      // `finished` rejects when a transition is cancelled, which ends it too.
      await Promise.all(transitions.map((a) => a.finished.catch(() => undefined)));

      const header = heading.closest('main')!.querySelector<HTMLElement>(':scope > * > :has(h1)')!;
      const scroller = heading.closest('[data-strapi-main-content]')!;
      return { headerHeight: header.offsetHeight, pageHeight: scroller.scrollHeight };
    });
  }

  /* --- Toolbar: sort, filters --------------------------------------------------------------- */

  /** Picks a sort option. The menu stays open on select, so Escape closes it. */
  async sortBy(option: string) {
    await this.sortMenuTrigger.click();
    await this.page.getByRole('menuitemradio', { name: option, exact: true }).click();
    await this.page.keyboard.press('Escape');
    await expect(this.page.getByRole('menuitemradio', { name: option })).toBeHidden();
  }

  /**
   * Picks a filter: the field's submenu, then the value. Types are `menuitemcheckbox`, date
   * presets `menuitemradio`. Escape closes the menu.
   */
  async filterBy(field: string, value: string) {
    await this.filterMenuTrigger.click();
    await this.page.getByRole('menuitem', { name: field, exact: true }).hover();
    await this.page
      .getByRole('menuitemcheckbox', { name: value, exact: true })
      .or(this.page.getByRole('menuitemradio', { name: value, exact: true }))
      .click();
    await this.page.keyboard.press('Escape');
    await expect(this.page.getByRole('menu', { name: 'Filter' })).toBeHidden();
  }

  /** Changes the condition of a date filter on its badge: `within the last` → `not within…`. */
  async changeFilterCondition(from: string, to: string) {
    await this.filterBadges.getByRole('button', { name: from, exact: true }).click();
    await this.page.getByRole('button', { name: to, exact: true }).click();
  }

  /** Removes the badge of a filter, by its field label (`Type`). */
  async removeFilterBadge(field: string) {
    await this.page.getByRole('button', { name: `Remove ${field} filter` }).click();
  }

  /* --- Bulk actions ------------------------------------------------------------------------- */

  /** A button of the bulk action bar. */
  bulkAction(name: 'Select all' | 'Move' | 'Delete' | 'Clear selection') {
    return this.bulkActionsBar.getByRole('button', { name, exact: true });
  }

  /** Bulk delete of the selection, confirmed. Waits for the success notification. */
  async bulkDeleteSelection() {
    await this.bulkAction('Delete').click();
    await this.confirm();
    await expect(new Notifications(this.page).get(/been deleted/)).toBeVisible();
  }

  /**
   * Bulk move of the selection: the "Move elements to" dialog, the destination in its Location
   * select, Move. Waits for the success notification.
   */
  async bulkMoveSelectionTo(destination: string) {
    await this.bulkAction('Move').click();
    await this.moveTo(destination);
  }

  /** In the open "Move elements to" dialog: picks the destination and moves. */
  async moveTo(destination: string) {
    await this.moveDialog.getByRole('combobox').click();
    // Exact: a nested folder's option name carries its parent's.
    await this.page.getByRole('option', { name: destination, exact: true }).click();
    await this.moveDialog.getByRole('button', { name: 'Move' }).click();
    await expect(this.moveSuccessNotification).toBeVisible();
  }

  /** Cancels the "Move elements to" dialog. */
  async cancelMove() {
    await this.moveDialog.getByRole('button', { name: 'Cancel' }).click();
  }

  /** In the "More actions" menu of an item: an action (`Rename folder`, `Delete folder`…). */
  itemAction(name: string) {
    return this.page.getByRole('menuitem', { name, exact: true });
  }

  /** The rename folder dialog. */
  get renameFolderDialog() {
    return this.page.getByRole('dialog', { name: 'Rename folder' });
  }

  /** Renames a folder from its "More actions" menu. */
  async renameFolder(name: string, newName: string) {
    await this.openItemActions(name);
    await this.itemAction('Rename folder').click();
    await this.renameFolderDialog.getByRole('textbox', { name: 'Folder name' }).fill(newName);
    await this.renameFolderDialog.getByRole('button', { name: 'Save' }).click();
  }

  /** "N items": the count of the open folder, under its name on narrow screens. */
  get itemCount() {
    return this.page.getByText(/^\d+ items?$/);
  }

  /** A button of the header breadcrumb: `Home`, `Show more folders`. */
  breadcrumbButton(name: string) {
    return this.breadcrumb.getByRole('button', { name, exact: true });
  }

  /** The items of the open menu (the breadcrumb's hidden folders…). */
  get menuItems() {
    return this.page.getByRole('menuitem');
  }

  menuItem(name: string) {
    return this.page.getByRole('menuitem', { name, exact: true });
  }

  /* --- Notifications ------------------------------------------------------------------------ */

  /** "N element(s) has/have been moved from <source> to <destination>". */
  get moveSuccessNotification() {
    return new Notifications(this.page).get(/been moved/);
  }

  /* --- Folder tree -------------------------------------------------------------------------- */

  /** A folder of the sidebar tree, by its exact name. */
  treeFolder(name: string) {
    return this.folderTree.getByRole('button', { name, exact: true });
  }

  /** The expand button of a folder of the tree. */
  treeFolderExpand(name: string) {
    return this.folderTree.getByRole('button', { name: `Expand ${name}` });
  }

  /* --- Drag and drop (dnd-kit pointer sensor) ---------------------------------------------- */

  /**
   * Drags an item of the list (asset or folder, either view) onto a target and drops it. The
   * pointer first moves 12px: dnd-kit starts a drag past 8px (see `startDrag`).
   */
  async dragItemOnto(name: string, target: Locator) {
    await this.startDrag(name);
    await this.pointAt(target);
    await this.page.mouse.up();
  }

  /** Drags an item onto a folder of the list. */
  async dragItemToFolder(name: string, folder: string) {
    await this.dragItemOnto(name, this.item(folder));
  }

  /** Drags an item onto a folder of the sidebar tree. */
  async dragItemToTreeFolder(name: string, folder: string) {
    await this.dragItemOnto(name, this.treeFolder(folder));
  }

  /** Drags an item onto the Home row of the tree. */
  async dragItemToHome(name: string) {
    await this.dragItemOnto(name, this.homeTreeRow);
  }

  /**
   * Picks an item up and holds it over `target` with the button down. The test waits for what
   * hovering causes (a spring-loaded folder opening), then `dropDraggedItemOn`.
   */
  async dragItemOver(name: string, target: Locator) {
    await this.startDrag(name);
    await this.pointAt(target);
  }

  /**
   * Picks an item up and holds it 60px right and below its centre, with the button down. Returns
   * the pointer position. Release with `page.mouse.up()`.
   */
  async grabItemAndHold(name: string) {
    const { x, y } = await this.startDrag(name);
    const hold = { x: x + 60, y: y + 60 };
    await this.page.mouse.move(hold.x, hold.y, { steps: 12 });
    return hold;
  }

  /** Drags a folder of the list and drops it back onto itself. */
  async dragFolderToSelf(name: string) {
    const { x, y } = await this.startDrag(name);
    await this.page.mouse.move(x, y);
    await this.page.mouse.up();
  }

  /** Ends a drag started by `dragItemOver` by dropping on `target`. */
  async dropDraggedItemOn(target: Locator) {
    await this.pointAt(target, 8);
    await this.page.mouse.up();
  }

  /**
   * Presses on an item and moves 12px, then waits for the drag preview: moves sent before
   * dnd-kit has started the drag are lost, and the drop then lands on no target (seen in WebKit).
   */
  private async startDrag(name: string) {
    const { x, y } = await this.centre(this.item(name));
    await this.page.mouse.move(x, y);
    await this.page.mouse.down();
    await this.page.mouse.move(x + 12, y);
    await expect(this.dragOverlayChip).toBeVisible();
    return { x, y };
  }

  /**
   * Moves the dragged item onto `target`, then settles the pointer there. dnd-kit picks the drop
   * target from its `over` state, which it sets in an effect one render after the move. A release
   * sent before that render drops on the previous target (seen in WebKit on Linux CI: a sidebar
   * row is small, so the previous target is "none" and the drag is cancelled). So: wait for the
   * drag preview to reach the pointer, move once more inside the target, and wait again. React
   * flushes the pending `over` update before it renders that second move.
   */
  private async pointAt(target: Locator, steps = 12) {
    const { x, y } = await this.centre(target);
    await this.page.mouse.move(x - 2, y, { steps });
    await this.expectDragPreviewAt(x - 2, y);
    await this.page.mouse.move(x, y);
    await this.expectDragPreviewAt(x, y);
  }

  /**
   * The drag preview is centred on the pointer (`snapCenterToCursor`) once dnd-kit has rendered the
   * move. Reads the box without waiting for the preview, so a cancelled drag fails here.
   */
  private async expectDragPreviewAt(x: number, y: number) {
    await expect
      .poll(() =>
        this.dragOverlayChip.evaluateAll(
          (chips, pointer) => {
            const box = chips[0]?.getBoundingClientRect();
            return box
              ? Math.max(
                  Math.abs(box.x + box.width / 2 - pointer.x),
                  Math.abs(box.y + box.height / 2 - pointer.y)
                )
              : Infinity;
          },
          { x, y }
        )
      )
      .toBeLessThan(1);
  }

  private async centre(locator: Locator) {
    await expect(locator).toBeVisible();
    const box = await locator.boundingBox();
    if (!box) {
      throw new Error(`No bounding box for ${locator}`);
    }
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }
}
