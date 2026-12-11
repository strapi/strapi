import { BASE_SEED, UPLOADS, accessToken, expect, test } from '../../../fixtures';
import { EditViewPage, LegacyMediaField, LegacyUploadDialog, ListViewPage } from '../../../pages';

/**
 * The `media.upload-and-attach` critical path, against the **legacy** media field, to be deleted
 * with the legacy Media Library. Every step below (the "Add new assets" upload step, "Upload 1
 * asset to the library", "Finish", the carousel) belongs to the legacy input: the current field
 * is covered by `media-library-content-manager.ui-test.ts`.
 *
 * The legacy test added a single media field to Article in the Content-Type Builder first (its
 * schema had none). The ui schema has one, `Author.profile`: the test attaches the asset there.
 */
test.use({ appVariant: 'legacy-media-library', seedPlan: BASE_SEED });

test(
  'an uploaded asset can be attached to an entry, published, and is served by the API',
  { tag: ['@critical'] },
  async ({ page, seeded, storageStates }) => {
    expect(seeded.media.length).toBeGreaterThan(0);
    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);
    const profile = new LegacyMediaField(page, 'profile');
    const picker = new LegacyUploadDialog(page);

    // --- Create an entry and open the picker from the media field's empty state ---
    await page.goto('/admin');
    await list.open('Author');
    await list.createEntry();
    await entry.waitFor('Create an entry');
    await entry.textField('name').fill('Author with a profile picture');
    await profile.emptyState.click();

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
    await expect(profile.emptyState).toBeHidden();
    await expect(profile.asset('test-image.jpg')).toBeVisible();

    // --- Save, then publish ---
    await entry.saveAndWait();
    await entry.publishAndWait();

    // --- Survives a reload: the relation persisted, it wasn't just held in form state ---
    await page.reload();
    await expect(profile.asset('test-image.jpg')).toBeVisible();

    // --- The API returns the media populated, and the file is really served ---
    const res = await page.request.get(
      `/content-manager/collection-types/api::author.author/${entry.documentId()}`,
      { headers: { Authorization: `Bearer ${accessToken(storageStates.admin)}` } }
    );
    expect(res.status(), 'GET content-manager entry').toBe(200);
    const { data } = await res.json();

    expect(data.profile, 'media field was not populated on the returned entry').toBeTruthy();
    expect(data.profile.name).toBe('test-image.jpg');
    // Upload -> attach -> publish -> served. Without this the test would pass against a broken
    // provider that records the relation but never persists the file.
    const media = await page.request.get(data.profile.url);
    expect(media.status(), `GET ${data.profile.url}`).toBe(200);
  }
);
