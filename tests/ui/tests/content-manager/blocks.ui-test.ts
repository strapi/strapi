import { expect, test } from '../../fixtures';
import { BlocksField, EditViewPage } from '../../pages';
import { Navigation } from '../../components';

test.describe('Blocks editor', () => {
  // The test writes the homepage: back to an empty database before each run.
  test.use({ resetScope: 'test' });

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin');
  });

  test('adds a code block and specifies the language', async ({ page }) => {
    const entry = new EditViewPage(page);
    const blocks = new BlocksField(page, 'content');

    // Write some text into a blocks editor
    const code = 'const problems = 99';
    await new Navigation(page).openContentManager('Homepage');
    await entry.waitFor('Homepage');
    await blocks.editor.click();
    await blocks.editor.fill(code);
    await expect(blocks.editor).toContainText(code);

    // Use the toolbar to convert the block to a code block and specify the language
    await blocks.setBlockType('Code block');
    await blocks.codeBlock(code).click();
    await expect(blocks.codeLanguage).toHaveText('Plain text');
    await blocks.setCodeLanguage('Fortran');
    await expect(blocks.codeLanguage).toHaveText('Fortran');

    // Ensure we're not in the middle of the code block, so that double enter creates a new block
    for (let i = 0; i < code.length; i += 1) {
      await page.keyboard.press('ArrowRight');
    }
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(blocks.codeLanguage).not.toBeVisible();

    // Save and reload to make sure the change is persisted.
    await entry.saveAndWait();

    await page.reload();
    await entry.waitFor('Homepage');
    await expect(blocks.codeBlock(code)).toBeVisible();

    // After reload the toolbar reflects whichever block has focus: click the saved code to focus
    // that block again, so the toolbar shows the language.
    await blocks.codeBlock(code).click();
    await expect(blocks.codeLanguage).toHaveText('Fortran');
  });
});
