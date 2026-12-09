import { first } from 'lodash';
import type { Context } from '../../types';
import type createConstants from '../../constants';

export default ({ strapi }: Context) =>
  () => {
    const { GRAPHQL_SCALAR_OPERATORS } = strapi
      .plugin('graphql')
      .service<ReturnType<typeof createConstants>>('constants');

    return (
      Object.entries(GRAPHQL_SCALAR_OPERATORS)
        // To be valid, a GraphQL scalar must have at least one operator enabled
        .filter(([, value]) => value.length > 0)
        // Only keep the key (the scalar name)
        .map(first)
    );
  };
