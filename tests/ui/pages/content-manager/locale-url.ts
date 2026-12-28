/**
 * The URL of a Content Manager page in a locale (i18n), for `expect(page).toHaveURL()`:
 * `localeUrl('es')` matches `?plugins[i18n][locale]=es`, `localeUrl()` any locale.
 */
export function localeUrl(code?: string): RegExp {
  return new RegExp(`[?&]plugins\\[i18n\\]\\[locale\\]=${code ?? '[^&]+'}(&|$)`);
}

/** The code of a locale, from its display name: `localeCode('Spanish (es)')` is `es`. */
export function localeCode(name: string): string {
  const code = /\(([^()]+)\)$/.exec(name)?.[1];
  if (!code) {
    throw new Error(`No locale code in "${name}"`);
  }
  return code;
}
