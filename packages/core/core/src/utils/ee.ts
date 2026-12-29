import type { Core } from '@strapi/types';

/**
 * Libre Strapi has no Enterprise Edition and no license. `strapi.ee` stays because plugins and
 * core read it, and always answers as an app without a license.
 */
type Edition = Core.Strapi['ee'] & {
  init: (...args: unknown[]) => void;
  checkLicense: (...args: unknown[]) => Promise<void>;
};

export const ee: Edition = Object.freeze({
  init() {},
  checkLicense: () => Promise.resolve(),
  seats: undefined,
  type: undefined,
  expireAt: undefined,
  isEE: false,
  isTrial: false,
  subscriptionId: undefined,
  planPriceId: undefined,
  licenseStatus: 'none' as const,
  renewalDate: null,
  planFeatureCatalog: [],
  retainedLicense: null,
  getTrialEndDate: async () => null,
  getAdminUsersAcrossInstances: async () => null,
  features: Object.freeze({
    isEnabled: () => false,
    list: () => [],
    get: () => undefined,
  }),
  entitlements: Object.freeze({
    register() {},
    list: () => [],
    listRetained: () => [],
  }),
});
