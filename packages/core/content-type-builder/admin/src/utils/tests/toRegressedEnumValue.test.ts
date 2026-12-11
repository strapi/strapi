import { strings } from '@strapi/utils';

import { toGraphQLEnumName } from '../toRegressedEnumValue';

describe('toGraphQLEnumName', () => {
  it.each(['true', 'false', 'null', 'True', 'NULL', '_true', 'a a', 'München', 'draft'])(
    'gives the same name as @strapi/utils for %s',
    (value) => {
      expect(toGraphQLEnumName(value)).toBe(strings.toGraphQLEnumName(value));
    }
  );
});
