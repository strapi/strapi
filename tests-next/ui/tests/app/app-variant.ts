import type { Page } from '@playwright/test';

/** What the admin bundle of the page's app was built with (`window.strapi`, see browserStrapi.ts). */
export const adminBuild = async (page: Page) => {
  await page.goto('/admin');
  await page.getByRole('link', { name: 'Content Manager' }).first().waitFor();
  return page.evaluate(() => {
    const { strapi } = window as unknown as {
      strapi: { featureFlags: { isEnabled: (name: string) => boolean } };
    };
    return { legacyMediaLibrary: strapi.featureFlags.isEnabled('useLegacyMediaLibrary') };
  });
};
