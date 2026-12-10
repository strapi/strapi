import { mapValues, get } from 'lodash';
import type { Core } from '@strapi/types';
import type { Context } from '../../types';

export default ({ strapi }: Context) => ({
  graphqlScalarToOperators(graphqlScalar: string) {
    // Untyped, as the lookups were on develop: the published return type stays develop's. A type
    // argument would replace the registered contracts, which strict types refuse.
    const { GRAPHQL_SCALAR_OPERATORS } = strapi
      .plugin('graphql')
      .service('constants') as Core.Service;
    const { operators } = (strapi.plugin('graphql').service('builders') as Core.Service).filters;

    const associations = mapValues(GRAPHQL_SCALAR_OPERATORS, (operatorNames: string[]) =>
      operatorNames.map((operatorName) => operators[operatorName])
    );

    return get(associations, graphqlScalar);
  },
});
