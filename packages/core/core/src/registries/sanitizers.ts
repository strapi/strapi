import _, { PropertyName } from 'lodash';
import type { Core } from '@strapi/types';
import type { sanitize } from '@strapi/utils';

/** With strict types, the sanitizers of the contract. Without, as on develop. */
type Sanitizer = Core.IsStrict extends true ? sanitize.Sanitizer : (value: unknown) => unknown;

const sanitizersRegistry = () => {
  const sanitizers: Record<string, Sanitizer[]> = {};

  return {
    get(path: PropertyName): Sanitizer[] {
      return _.get(sanitizers, path, []);
    },

    add(path: PropertyName, sanitizer: Sanitizer) {
      this.get(path).push(sanitizer);
      return this;
    },

    set(path: PropertyName, value = []) {
      _.set(sanitizers, path, value);
      return this;
    },

    has(path: PropertyName) {
      return _.has(sanitizers, path);
    },
  };
};

export default sanitizersRegistry;
