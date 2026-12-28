import { expect, type Page } from '@playwright/test';

import { accessToken } from '../../fixtures';
import { ContentTypeBuilderPage, EditViewPage } from '../../pages';

export const ARTICLE_UID = 'api::article.article';
export const HOMEPAGE_UID = 'api::homepage.homepage';
export const AUTHOR_UID = 'api::author.author';

/**
 * Writes to the Content Manager admin API as the Super Admin, with its token: each write makes a
 * history version, like the same action in the panel (entries seeded with a plan get none, they
 * are written outside of a request). A test builds the versions it starts from with them, and
 * runs only its own scenario in the panel.
 */
export class ContentManagerApi {
  private readonly page: Page;

  private readonly headers: Record<string, string>;

  constructor(page: Page, storageState: string) {
    this.page = page;
    this.headers = { Authorization: `Bearer ${accessToken(storageState)}` };
  }

  private async send(method: 'POST' | 'PUT', url: string, data: Record<string, unknown> = {}) {
    const res = await this.page.request.fetch(url, { method, headers: this.headers, data });
    expect(res.ok(), `${method} ${url}: ${res.status()} ${await res.text()}`).toBe(true);
    return (await res.json()) as { data: { documentId: string } };
  }

  /** Creates a draft entry of a collection type in a locale, and returns its documentId. */
  async createEntry(uid: string, locale: string, data: Record<string, unknown>) {
    const res = await this.send(
      'POST',
      `/content-manager/collection-types/${uid}?locale=${locale}`,
      data
    );
    return res.data.documentId;
  }

  async publishEntry(uid: string, documentId: string, locale: string) {
    await this.send(
      'POST',
      `/content-manager/collection-types/${uid}/${documentId}/actions/publish?locale=${locale}`
    );
  }

  /** Creates or updates the draft of a single type in a locale. */
  async saveSingleType(uid: string, locale: string, data: Record<string, unknown>) {
    await this.send('PUT', `/content-manager/single-types/${uid}?locale=${locale}`, data);
  }

  async publishSingleType(uid: string, locale: string) {
    await this.send(
      'POST',
      `/content-manager/single-types/${uid}/actions/publish?locale=${locale}`
    );
  }
}

/** Opens the edit view of an entry by its URL, and waits for its title. */
export const openArticle = async (
  page: Page,
  documentId: string,
  locale: string,
  title: string
) => {
  await page.goto(
    `/admin/content-manager/collection-types/${ARTICLE_UID}/${documentId}?plugins[i18n][locale]=${locale}`
  );
  await new EditViewPage(page).waitFor(title);
};

/**
 * Opens the Homepage single type in a locale by its URL, and waits for its title: the entry's,
 * or `Homepage` (the content type's name) in a locale with no entry.
 */
export const openHomepage = async (page: Page, locale: string, title: string) => {
  await page.goto(
    `/admin/content-manager/single-types/${HOMEPAGE_UID}?plugins[i18n][locale]=${locale}`
  );
  await new EditViewPage(page).waitFor(title);
};

/**
 * Renames the `title` field of a content type to `titleRename` in the Content-Type Builder, and
 * declines to keep its data: history then sees a field deleted and a new one (`Unknown fields`).
 * The test needs `changesSchema`.
 */
export const renameTitleField = async (page: Page, contentType: string) => {
  const builder = new ContentTypeBuilderPage(page);
  await builder.open(contentType);
  await builder.editField('title');
  await builder.fieldDialog.name.fill('titleRename');
  await builder.fieldDialog.finish();
  await builder.save({ renames: 'discard' });
  await expect(builder.field('titleRename')).toBeVisible();
};
