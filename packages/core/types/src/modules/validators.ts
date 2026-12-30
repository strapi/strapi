import type { validate } from '@strapi/utils';

export interface ValidatorsRegistry {
  get(path: string): validate.Validator[];
  /** With `{ withOptions: true }` the validator also gets `{ auth, action }` as its second argument */
  add(path: string, validator: validate.Validator, options?: { withOptions?: boolean }): this;
  set(path: string, value?: validate.Validator[]): this;
  has(path: string): boolean;
}
