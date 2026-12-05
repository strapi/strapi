// no-code-e2e: scenario=tests-next/ui/scenarios/content-manager/create-and-publish-article.md id=cm-create-and-publish-article hash=0685c6695f16
// Generated from tests-next/ui/scenarios/content-manager/create-and-publish-article.md. Do not edit by hand: change the scenario instead.
import { expect, test } from '../../../fixtures';
import { EditViewPage, ListViewPage } from '../../../pages';

const published = (title: string) => ({
  uid: 'api::article.article',
  data: { title },
  status: 'published' as const,
});

test.describe('Create and publish an article', () => {
  test.use({
    role: 'editor',
    seedPlan: {
      entries: [published('Article one'), published('Article two'), published('Article three')],
    },
  });

  test('creates an article and publishes it', { tag: ['@critical'] }, async ({ page, seeded }) => {
    expect(seeded.entries).toHaveLength(3);

    const list = new ListViewPage(page);
    const entry = new EditViewPage(page);

    await list.goto('api::article.article', 'Article');
    await list.createEntry();
    await entry.textField('title').fill('Hello world');

    await entry.publishButton.click();
    await expect(entry.notification('Published document')).toBeVisible();

    await entry.back();
    await expect(list.heading('Article')).toBeVisible();

    await expect(list.entryRows).toHaveCount(4);
    await expect(list.rowStatus('Hello world', 'published')).toBeVisible();
  });
});
