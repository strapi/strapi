import { isEmpty } from 'lodash';

import { getService } from '../utils';

/**
 * The two-factor side of the `admin::user` lifecycles, subscribed only while the future flag is on.
 * With the flag off nothing here runs. Once it is back on, the boot reconcile removes the rows of
 * users deleted meanwhile, and a device trusted under a password changed meanwhile is refused and
 * removed when it is presented: its `passwordBinding` no longer matches (`consumeTrustedDevice`).
 */
export const registerMfaModelHooks = () => {
  strapi.db.lifecycles.subscribe({
    models: ['admin::user'],
    async beforeDelete(event) {
      // `delete` removes the first user matching `where`, whatever its keys, and throws without one
      const { where } = event.params;
      if (where === undefined || isEmpty(where)) {
        return;
      }

      const user = await strapi.db.query('admin::user').findOne({ where, select: ['id'] });
      if (user !== null) {
        await getService('mfa').purgeUser(String(user.id));
      }
    },
    async beforeUpdate(event) {
      // A role change can take the account off the two-factor clock; the check needs the old roles
      if (event.params.data?.roles !== undefined) {
        const previous = await strapi.db
          .query('admin::user')
          .findOne({ where: event.params.where, populate: ['roles'] });
        if (previous) {
          await getService('mfa').clearGraceIfStale(previous);
        }
      }
    },
    async afterUpdate(event) {
      if (event.params.data?.password !== undefined && event.result) {
        // A browser trusted under the old password must not skip the second factor under the new one
        const mfa = getService('mfa');
        const userId = String(event.result.id);
        await (mfa.isEnabled()
          ? mfa.revokeAllTrustedDevices(userId)
          : mfa.clearTrustedDevices(userId));
      }
    },
  });
};
