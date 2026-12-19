import { getService } from '../utils';

const isValidCondition = (condition: unknown) => {
  const { conditionProvider } = getService('permission');

  return typeof condition === 'string' && conditionProvider.has(condition);
};

export { isValidCondition };
