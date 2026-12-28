import type { Locator, Page } from '@playwright/test';

import { escapeRegExp } from '../regexp';

/**
 * A field of the edit view, by its label, that holds `inner`.
 *
 * Media, Blocks and component fields have no role or accessible name that groups their label with
 * their controls (a design-system `Field.Root` is a plain `div`), and every media field has an
 * `Add asset` button. So this is the one structural lookup of the suite: the innermost `div`
 * holding both the label and `inner` (an element only the field's root holds). The outer wrappers
 * hold them too and come first in document order, hence `.last()`. A label is the attribute name,
 * then the count of a repeatable component (`lineup (2)`), then `*` when required.
 */
export const editViewField = (page: Page, label: string, inner: Locator) =>
  page
    .locator('div')
    .filter({
      has: page.locator('label', {
        hasText: new RegExp(`^${escapeRegExp(label)}(\\u00a0\\(\\d+\\))?\\*?$`),
      }),
    })
    .filter({ has: inner })
    .last();
