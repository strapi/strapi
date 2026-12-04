import { BASE_SEED, UPLOADS, accessToken, expect, test } from '../../../fixtures';
import {
  ContentTypeBuilderPage,
  EditViewPage,
  LegacyMediaField,
  LegacyUploadDialog,
  ListViewPage,
} from '../../../pages';

/**
 * The `media.upload-and-attach` critical path, against the **legacy** media field, to be deleted
 * with the legacy Media Library. Every step below (the "Add new assets" upload step, "Upload 1
 * asset to the library", "Finish", the carousel) belongs to the legacy input: the current field
 * is covered by `media-library-content-manager.ui-test.ts`.
 */
test.use({
  appVariant: 'legacy-media-library',
  seedPlan: BASE_SEED,
  resetScope: 'test',
  // The test adds a media field to Article in the Content-Type Builder.
  changesSchema: true,
});

test(
  'an uploaded asset can be attached to an entry, published, and is served by the API',
  { tag: ['@critical'] },
  async ({ page, seeded, storageStates }) => {
    expect(seeded.media.length).toBeGreaterThan(0);
    const builder = new ContentTypeBuilderPage(page);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const cover = new LegacyMediaField(page, 'cover');
    const picker = new LegacyUploadDialog(page);

    // The Article of the schema has no media field: the field under test is created first.
    await page.goto('/admin');
    await builder.open('Article');
    await builder.addField('Media');
    await builder.fieldDialog.name.fill('cover');
    await builder.fieldDialog.choose('Single media');
    await builder.fieldDialog.finish();
    await builder.save();

    // --- Create an entry and open the picker from the media field's empty state ---
    await list.open('Article');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('title').fill('Article with cover');
    await cover.emptyState.click();

    // The base seed has assets: the picker opens on its browse step, and the upload step is
    // behind "Add more assets".
    await expect(picker.tab('browse')).toBeVisible();
    await picker.button('Add more assets').click();

    // --- Upload from inside the picker ---
    await picker.addFiles(UPLOADS.image);
    await picker.upload(1);

    // The fresh upload comes back selected: it only needs confirming.
    await expect(picker.tab('Selected files 1')).toBeVisible();
    await picker.button('Finish').click();
    await expect(picker.root).toBeHidden();

    // --- Attached in the form, before saving ---
    await expect(cover.emptyState).toBeHidden();
    await expect(cover.asset('test-image.jpg')).toBeVisible();

    // --- Save, then publish ---
    await entry.saveAndWait();
    await entry.publishAndWait();

    // --- Survives a reload: the relation persisted, it wasn't just held in form state ---
    await page.reload();
    await expect(cover.asset('test-image.jpg')).toBeVisible();

    // --- The API returns the media populated, and the file is really served ---
    const res = await page.request.get(
      `/content-manager/collection-types/api::article.article/${entry.documentId()}`,
      { headers: { Authorization: `Bearer ${accessToken(storageStates.admin)}` } }
    );
    expect(res.status(), 'GET content-manager entry').toBe(200);
    const { data } = await res.json();

    expect(data.cover, 'media field was not populated on the returned entry').toBeTruthy();
    expect(data.cover.name).toBe('test-image.jpg');
    // Upload -> attach -> publish -> served. Without this the test would pass against a broken
    // provider that records the relation but never persists the file.
    const media = await page.request.get(data.cover.url);
    expect(media.status(), `GET ${data.cover.url}`).toBe(200);
  }
);
