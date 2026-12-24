import type { sanitize } from '@strapi/utils';

export interface SanitizersRegistry {
  get(path: string): sanitize.Sanitizer[];
  /** With `{ withOptions: true }` the sanitizer also gets `{ auth, action }` as its second argument */
  add(path: string, sanitizer: sanitize.Sanitizer, options?: { withOptions?: boolean }): this;
  set(path: string, value?: sanitize.Sanitizer[]): this;
  has(path: string): boolean;
}
