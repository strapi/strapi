import { first } from 'lodash';
import type { Context } from '../../types';
import type { Constants } from '../../constants';

export default ({ strapi }: Context) =>
  () => {
    // Plugin lookups are untyped without strict types: bind the result to the owner's contract.
    const { GRAPHQL_SCALAR_OPERATORS } = strapi.plugin('graphql').service('constants') as Constants;

    return (
      Object.entries(GRAPHQL_SCALAR_OPERATORS)
        // To be valid, a GraphQL scalar must have at least one operator enabled
        .filter(([, value]) => value.length > 0)
        // Only keep the key (the scalar name)
        .map(first)
    );
  };
