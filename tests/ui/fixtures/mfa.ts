import {
  queryDb,
  timeLeftInStep,
  totpFor,
  type SeedResult,
  type Server,
} from '@strapi/tests-shared';

/**
 * Two-factor authentication helpers of the `tests/admin/mfa-*` specs, which run on the `admin-mfa`
 * app variant (the `unstableAdminMfa` future flag). A spec drives through the panel what it is
 * about, and sets up the rest here, over the admin API.
 */

/** `TRUST_COOKIE_NAME` of @strapi/admin: the cookie of a trusted device. */
export const TRUST_COOKIE = 'strapi_admin_mfa_trust';

/** `REAUTH_HEADER` of @strapi/admin: the request header a step-up token travels in. */
const REAUTH_HEADER = 'X-Strapi-Reauth';

/** An admin user's id, as the seeders give it. */
type AdminUserId = SeedResult['adminUsers'][number]['id'];

const adminApi = async <T>(
  server: Server,
  token: string,
  pathname: string,
  { body, headers = {} }: { body?: unknown; headers?: Record<string, string> } = {}
): Promise<T> => {
  const res = await fetch(`${server.url}/admin${pathname}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`POST /admin${pathname} answered ${res.status}: ${text}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
};

export interface TotpEnrolment {
  /** The base32 secret, for `totpFor`. */
  secret: string;
  /** The ten recovery codes, already acknowledged. */
  recoveryCodes: string[];
}

/**
 * Sets up an authenticator app for the user whose admin session `token` is, as the profile does:
 * a password step-up, the enrolment, its verification and the acknowledgement of the recovery
 * codes. The session stays valid: enrolment signs out the user's other devices only.
 *
 * The verification spends the code of the previous step, so the test can use a code of the
 * current step at once (see `totpFor`).
 */
export const enrolTotp = async (
  server: Server,
  { token, password }: { token: string; password: string }
): Promise<TotpEnrolment> => {
  const stepUp = await adminApi<{ data: { reauthToken: string } }>(server, token, '/mfa/reauth', {
    body: { action: 'mfa.enrol', method: 'password', password },
  });
  const enrol = await adminApi<{ data: { secret: string } }>(server, token, '/mfa/enrol', {
    headers: { [REAUTH_HEADER]: stepUp.data.reauthToken },
  });
  const { secret } = enrol.data;
  await timeLeftInStep(5);
  const verify = await adminApi<{ data: { recoveryCodes: string[] } }>(
    server,
    token,
    '/mfa/enrol/verify',
    { body: { code: totpFor(secret, { stepsAgo: 1 }) } }
  );
  await adminApi(server, token, '/mfa/recovery-codes/ack');
  return { secret, recoveryCodes: verify.data.recoveryCodes };
};

/** The id of an admin user, by email. */
export const adminUserId = async (server: Server, email: string): Promise<AdminUserId> => {
  const user = await queryDb<{ id: AdminUserId } | null>(server, 'admin::user', 'findOne', {
    where: { email },
  });
  if (!user) {
    throw new Error(`No admin user ${email}.`);
  }
  return user.id;
};

/**
 * Ends the grace period of a user that two-factor authentication is required for, as if its
 * deadline had passed: their next password login is refused and locks the account. The deadline
 * is in the user's `admin::mfa-user-state` row, which their first login in grace created.
 */
export const expireMfaGrace = async (server: Server, userId: AdminUserId) => {
  const { count } = await queryDb<{ count: number }>(
    server,
    'admin::mfa-user-state',
    'updateMany',
    {
      where: { userId: Number(userId), graceUntil: { $notNull: true } },
      data: { graceUntil: new Date(Date.now() - 60_000).toISOString() },
    }
  );
  if (count !== 1) {
    throw new Error(`Expected one grace period to end for user ${userId}, ended ${count}.`);
  }
};
