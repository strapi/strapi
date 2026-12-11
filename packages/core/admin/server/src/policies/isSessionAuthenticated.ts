import { errors, policy } from '@strapi/utils';

import { getCallingAdminToken } from '../services/permission/ceiling-requester';

const { createPolicy } = policy;
const { PolicyError } = errors;

/**
 * Refuses a request made with an admin API token. The two-factor routes, the step-up and the
 * security settings act on the factors and the policy that protect interactive logins; a token is
 * not one, so it must not read or change them for its owner.
 *
 * A 403, not a 401: the token is valid and the request is authenticated, it is just not allowed
 * here. This matches the existing refusal of an admin token changing credentials on `/users/me`.
 * Placed after `admin::isAuthenticatedAdmin`, which answers an unauthenticated request first.
 */
export default createPolicy({
  name: 'admin::isSessionAuthenticated',
  handler(ctx) {
    if (getCallingAdminToken(ctx) !== null) {
      throw new PolicyError('This action needs an interactive admin session, not an API token');
    }
  },
});
