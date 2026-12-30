import { scaffoldDependency } from '@strapi/tests-shared';

import { scaffoldEndUsersFixtures } from './end-users-fixtures';

/** The app's models need the GraphQL plugin, which the generated apps do not have */
export const scaffoldGraphql = (app: Parameters<typeof scaffoldDependency>[0]) => {
  scaffoldDependency(app, '@strapi/plugin-graphql');
  scaffoldEndUsersFixtures(app);
};

/** The Users & Permissions `login` mutation, with the selection the compat tests read */
export const LOGIN = `mutation ($identifier: String!, $password: String!) {
  login(input: { identifier: $identifier, password: $password }) {
    jwt
    user { id documentId email username confirmed blocked company role { name } }
  }
}`;
