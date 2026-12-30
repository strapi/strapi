import _, { PropertyName } from 'lodash';
import { withOptions } from '@strapi/utils';

type Sanitizer = (value: unknown) => unknown;

const sanitizersRegistry = () => {
  const sanitizers: Record<string, Sanitizer[]> = {};

  return {
    get(path: PropertyName): Sanitizer[] {
      return _.get(sanitizers, path, []);
    },

    /**
     * A sanitizer gets the schema alone. With `{ withOptions: true }` it also gets `{ auth, action }`.
     */
    add(path: PropertyName, sanitizer: Sanitizer, options: { withOptions?: boolean } = {}) {
      this.get(path).push(options.withOptions === true ? withOptions(sanitizer) : sanitizer);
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
