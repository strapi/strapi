/**
 * Values from packages/core/admin/server/src/services/constants, which the package doesn't
 * export: the tests send them as the admin does.
 */

const DAY_IN_MS = 24 * 60 * 60 * 1000;

export const API_TOKEN_LIFESPANS = {
  UNLIMITED: null,
  DAYS_7: 7 * DAY_IN_MS,
  DAYS_30: 30 * DAY_IN_MS,
  DAYS_90: 90 * DAY_IN_MS,
};

export const TRANSFER_TOKEN_LIFESPANS = {
  UNLIMITED: null,
  DAYS_7: 7 * DAY_IN_MS,
  DAYS_30: 30 * DAY_IN_MS,
  DAYS_90: 90 * DAY_IN_MS,
};
