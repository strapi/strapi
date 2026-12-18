import _, { PropertyName } from 'lodash';
import { withOptions } from '@strapi/utils';

type Validator = unknown;

const validatorsRegistry = () => {
  const validators: Record<string, Validator[]> = {};

  return {
    get(path: PropertyName): Validator[] {
      return _.get(validators, path, []);
    },

    /**
     * A validator gets the schema alone. With `{ withOptions: true }` it also gets `{ auth, action }`.
     */
    add(path: PropertyName, validator: Validator, options: { withOptions?: boolean } = {}) {
      this.get(path).push(
        options.withOptions === true ? withOptions(validator as (...args: any[]) => any) : validator
      );
      return this;
    },

    set(path: PropertyName, value = []) {
      _.set(validators, path, value);
      return this;
    },

    has(path: PropertyName) {
      return _.has(validators, path);
    },
  };
};

export default validatorsRegistry;
