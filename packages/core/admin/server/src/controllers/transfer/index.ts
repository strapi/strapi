import { mapKeys } from 'lodash';
import token from './token';

const prefixActionsName = (prefix: string, dict: any) =>
  mapKeys(dict, (_value, key) => `${prefix}-${key}`);

export default {
  ...prefixActionsName('token', token),
};
