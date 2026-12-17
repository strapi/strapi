/**
 * `@strapi/tests-e2e/fixtures`: what a ui test imports. See "Writing a test" in the README.
 *
 * - `test`: Playwright's `test` with the worker's Strapi `server`, the page logged in as a
 *   `role`, database resets (`resetScope`), edition and features (`features`, `requires`) and
 *   seeding (`seed`, `seedPlan` + `seeded`, `unique`).
 * - `expect`: Playwright's `expect`.
 * - `ROLES`, `CREDENTIALS`: the role users every worker logs in before its snapshot.
 * - `logIn`, `accessToken`: an API login for a seeded admin user, and the bearer token of a
 *   storage state. `LOGGED_OUT`: the storage state of a second, logged-out browser context.
 * - `setRateLimits`: turn the login rate limits on or off in the worker's server.
 * - `BASE_SEED`: the seed plan of the legacy `with-admin` entries, for `test.use({ seedPlan })`.
 * - `BASE_SHOP`: the shop entry of `BASE_SEED`, for a plan that seeds it with other data.
 * - `UPLOADS`: the files the Media Library tests upload.
 * - `enrolTotp`, `expireMfaGrace`, `adminUserId`, `TRUST_COOKIE`: two-factor setup over the admin
 *   API, for the specs on the `admin-mfa` app variant.
 */
export { test } from './seed';
export { BASE_SEED, BASE_SHOP } from './base-seed';
export { setRateLimits } from './rate-limit';
export { UPLOADS } from './uploads';
export { TRUST_COOKIE, adminUserId, enrolTotp, expireMfaGrace } from './mfa';
export type { TotpEnrolment } from './mfa';
export { expect } from '@playwright/test';
export { CREDENTIALS, GUIDED_TOUR_OFF, LOGGED_OUT, ROLES, accessToken, logIn } from './auth';

export type { AppOptions, AppWorkerFixtures, AuthOptions, ResetOptions, ResetScope } from './app';
export type { Credentials, Role } from './auth';
export type { SeedFixtures, SeedOptions, SeedWorkerFixtures, Seeded } from './seed';
export type {
  Edition,
  InstanceFeatures,
  Requirements,
  SeedPlan,
  SeedResult,
  Server,
} from '@strapi/tests-shared';
