import { describe, test, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import type { Core } from '@strapi/types';
import { errors, getDeviceName } from '@strapi/utils';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { verifyRegistrationResponse, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { MFA_ERROR_CODES } from '../../../../shared/utils/mfa-error-codes';
import createMfaService, { MAX_EVENTS_PER_USER, RECENT_EVENTS_LIMIT } from '../mfa';
import { base32Decode, base32Encode, generateTotp, generateTotpSecret } from '../../utils/totp';
import {
  hashTrustToken,
  MAX_TRUSTED_DEVICES_PER_USER,
  passwordBindingOf,
} from '../mfa-trusted-devices';
import { PASSKEY_CAP_MESSAGE, MAX_PASSKEYS_PER_USER } from '../mfa-passkeys';
import { MFA_DEFAULTS } from '../../config/mfa';
import { resetSecuritySettingsWarnings } from '../security-settings';
import { coreStoreShim } from '../../mfa/__tests__/core-store-shim';

/**
 * Mocks exactly the two passkey verification functions and nothing else. What is under test here
 * is our wiring -- challenge consumption, owner scoping, marshalling, counters, charging,
 * cascades -- not `@simplewebauthn`'s cryptography, which has its own suite upstream and whose
 * call shapes are pinned in `webauthn-library-contract.vitest.test.ts`. `generateRegistrationOptions`
 * and `generateAuthenticationOptions` are deliberately left real: they are pure, they mint the
 * challenge these tests then have to match, and they enforce the `Uint8Array` userID.
 */
vi.mock('@simplewebauthn/server', async () => ({
  ...(await vi.importActual<typeof import('@simplewebauthn/server')>('@simplewebauthn/server')),
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));

const USER_UID = 'admin::user';
const AUTH_SECRET = 'test-admin-auth-secret';
const RECOVERY_UID = 'admin::mfa-recovery-code';
const CHALLENGE_UID = 'admin::mfa-challenge';
const CHALLENGE_ATTEMPTS_COLUMN = 'attempts';
const EVENT_UID = 'admin::mfa-event';
const TRUSTED_UID = 'admin::mfa-trusted-device';
const FACTOR_UID = 'admin::mfa-factor';
const USER_STATE_UID = 'admin::mfa-user-state';
const ROLE_REQUIREMENT_UID = 'admin::mfa-role-requirement';
// The physical table name asserted against below, in the unique-constraint-translation test: the
// dialect error names it, and the generic message the caller actually sees must not.
const PASSKEY_TABLE = 'strapi_admin_mfa_factors';

type UserRow = Record<string, unknown>;

type RecoveryRow = { id: number; userId: string | number; codeHash: string; usedAt: Date | null };

interface ChallengeRow {
  id: number;
  token: string;
  userId: string;
  factorType: string;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
  [key: string]: unknown;
}

interface EventRow {
  id: number;
  userId: string;
  type: string;
  metadata: Record<string, unknown>;
  seenAt: Date | null;
  createdAt: Date;
  [key: string]: unknown;
}

interface TrustedRow {
  id: number;
  userId: string;
  tokenHash: string;
  deviceId: string | null;
  deviceName: string | null;
  expiresAt: Date;
  lastUsedAt: Date | null;
  createdAt: Date;
  [key: string]: unknown;
}

interface PasskeyRowFixture {
  id: number;
  userId: string;
  credentialId: string;
  publicKey: string;
  counter: number | string;
  transports: string | null;
  name: string;
  lastUsedAt: Date | null;
  createdAt: Date;
  [key: string]: unknown;
}

/**
 * `orderBy` as the query engine accepts it -- one `{ field: direction }` clause or an array of
 * them -- evaluated left to right until a clause distinguishes two rows. Same semantics the event
 * mocks implement inline; extracted here for the trusted-device mocks.
 */
const applyOrderBy = <T extends Record<string, unknown>>(rows: T[], orderBy: unknown): T[] => {
  let clauses: Array<Record<string, string>> = [];
  if (Array.isArray(orderBy)) {
    clauses = orderBy;
  } else if (orderBy) {
    clauses = [orderBy as Record<string, string>];
  }

  return [...rows].sort((a, b) => {
    for (const clause of clauses) {
      for (const [field, direction] of Object.entries(clause)) {
        const left = asComparable(a[field]);
        const right = asComparable(b[field]);
        if (left !== right) {
          return direction === 'desc' ? right - left : left - right;
        }
      }
    }
    return 0;
  });
};

/**
 * Coerces a value to something orderable for the `$gt`/`$lt` family. Deliberately narrow and
 * loud for anything that isn't a plausible datetime: every comparison the service actually issues
 * through `strapi.db.query` is on a datetime (`expiresAt`, `createdAt`, `mfaGraceUntil`), and a row
 * read through the query layer always yields a `Date` or `null` for one of those columns --
 * `@strapi/database`'s `DatetimeField.fromDB` guarantees it. A type this can't even attempt to
 * coerce (a string, an object, a boolean, ...) means the mock has drifted from the service and
 * should fail the test rather than silently compare as NaN and turn a whole class of filter into a
 * no-op.
 */
const asComparable = (value: unknown): number => {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  throw new Error(`Unsupported comparison value in mock: ${String(value)}`);
};

/**
 * A minimal `strapi.db.query` where-clause evaluator. Understands, at the top level: `$or`/`$and`
 * (logical combinators over nested `where` fragments), plain equality, and a bare `null`/
 * `undefined` condition (shorthand for "column is null"). Inside a per-field condition object it
 * understands `$in`/`$notIn` (membership, both sides compared with `String()`), `$ne`
 * (inequality), `$notNull`/`$null` (presence -- the enforcement stamps' scans and enforcement's
 * enforcement queries), and the four ordering operators `$gt`/`$gte`/`$lt`/`$lte` (the challenge
 * and event queries, plus `lockAccount`'s `mfaGraceUntil` check) -- which fail closed (`false`,
 * never a thrown comparison) against a null/undefined column, mirroring how SQL treats a `NULL`
 * on either side of an ordering or `NOT IN` comparison. Unknown operators throw, so a filter the
 * mock cannot honour can never be mistaken for one that matched nothing.
 */
const matchesWhere = (row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean =>
  Object.entries(where).every(([field, condition]) => {
    // `$or`/`$and` are the two logical combinators this mock understands: any one of the nested
    // `where` fragments matching is enough for `$or`, every one must match for `$and`. Everything
    // else in `where` still combines with AND by default, exactly like every other top-level key
    // here -- `pruneEvents`' deleteMany nests both an `$and` of two `$or`s at once.
    if (field === '$or') {
      return (condition as Array<Record<string, unknown>>).some((sub) => matchesWhere(row, sub));
    }
    if (field === '$and') {
      return (condition as Array<Record<string, unknown>>).every((sub) => matchesWhere(row, sub));
    }

    if (condition === null || condition === undefined) {
      return row[field] === null || row[field] === undefined;
    }

    if (typeof condition === 'object' && !(condition instanceof Date)) {
      return Object.entries(condition as Record<string, unknown>).every(([operator, value]) => {
        // `$notNull`/`$null`/`$notIn`/`$in`/`$ne` all take a `value` that isn't a single
        // orderable bound (a boolean, an array, or the excluded value itself), so every one of
        // them has to be handled before `asComparable` -- which only the ordering operators below
        // rely on -- ever sees it.
        if (operator === '$notNull') {
          const present = row[field] !== null && row[field] !== undefined;
          return value ? present : !present;
        }
        if (operator === '$null') {
          const absent = row[field] === null || row[field] === undefined;
          return value ? absent : !absent;
        }
        if (operator === '$notIn') {
          // SQL's `NOT IN` against a `NULL` column is `UNKNOWN`, which a `WHERE` clause treats as
          // excluding the row -- not matching it -- so a null/undefined column must fail closed
          // here too, the same as the ordering operators just below.
          if (row[field] === null || row[field] === undefined) {
            return false;
          }
          return !(value as unknown[]).some(
            (candidate) => String(candidate) === String(row[field])
          );
        }
        if (operator === '$in') {
          return (
            Array.isArray(value) && value.map((item) => String(item)).includes(String(row[field]))
          );
        }
        if (operator === '$ne') {
          return String(row[field]) !== String(value);
        }
        if (
          ['$gt', '$gte', '$lt', '$lte'].includes(operator) &&
          (row[field] === null || row[field] === undefined)
        ) {
          return false;
        }

        const current = asComparable(row[field]);
        const bound = asComparable(value);
        switch (operator) {
          case '$gt':
            return current > bound;
          case '$gte':
            return current >= bound;
          case '$lt':
            return current < bound;
          case '$lte':
            return current <= bound;
          default:
            throw new Error(`Unsupported operator in mock: ${operator}`);
        }
      });
    }

    // Dates by instant: `String(date)` drops the milliseconds
    if (condition instanceof Date) {
      return row[field] instanceof Date && asComparable(row[field]) === asComparable(condition);
    }

    return String(row[field]) === String(condition);
  });

/**
 * Pins `matchesWhere`'s own SQL fidelity directly, rather than only through whichever service
 * call happens to route through it: a null/undefined column must fail closed against `$notIn` and
 * every ordering operator, exactly as a real `NOT IN`/`<=` comparison against `NULL` excludes the
 * row instead of matching it. `updateMany` with `$notIn` on roles runs through this same
 * fixture, so a regression here would otherwise only surface there, several tasks later.
 */
describe('matchesWhere fixture', () => {
  test('$notIn on a null column is false, not true', () => {
    expect(matchesWhere({ roleId: null }, { roleId: { $notIn: [1, 2] } })).toBe(false);
  });

  test('$lte on a null column is false, not true', () => {
    expect(matchesWhere({ mfaGraceUntil: null }, { mfaGraceUntil: { $lte: new Date() } })).toBe(
      false
    );
  });
});

/** The physical column of `admin::mfa-user-state.failedAttempts` the fixture's metadata reports. */
const STATE_FAILED_ATTEMPTS_COLUMN = 'failed_attempts';

/**
 * Sets the account's attempt counter directly: `count` failures in a window that started
 * `startedSecondsAgo` seconds ago. Creates the state row when the account has none.
 */
const setAttemptWindow = (
  stateRows: Array<Record<string, unknown>>,
  userId: string,
  count: number,
  startedSecondsAgo = 0
) => {
  const startedAt = new Date(Date.now() - startedSecondsAgo * 1000);
  const row = stateRows.find((r) => String(r.userId) === userId);
  if (row) {
    row.failedAttempts = count;
    row.failedAttemptsWindowStartedAt = startedAt;
    return;
  }
  stateRows.push({
    id: 9000 + stateRows.length,
    userId: Number(userId),
    failedAttempts: count,
    failedAttemptsWindowStartedAt: startedAt,
  });
};

/** The account's attempt counter as the service left it. */
const failedAttemptsOf = (stateRows: Array<Record<string, unknown>>, userId: string) =>
  Number(stateRows.find((r) => String(r.userId) === userId)?.failedAttempts ?? 0);

/**
 * `strapi.db.queryBuilder` for the statements the service cannot express through
 * `strapi.db.query`: the conditional increments and decrements of the two attempt counters, the
 * challenge's `attempts` and the account's `failedAttempts`. Backed by the same live rows
 * `strapi.db.query` reads and writes, and `where` is evaluated against the **live** row at the
 * moment `execute` runs, so `UPDATE ... SET attempts = attempts + 1 WHERE id = ? AND attempts < ?`
 * really is one conditional statement whose affected-row count is the decision. The body contains
 * no `await` before the write, so each call runs to completion before any racing call resumes --
 * the single-threaded stand-in for a database's row-level atomicity.
 *
 * `increment` takes the physical column (the real builder hands it to knex untranslated), so the
 * challenge's `attemptsColumn` is a parameter: a test can prove the service resolves it from
 * metadata.
 */
const buildChallengeQueryBuilder =
  (rows: ChallengeRow[], attemptsColumn: string, stateRows: Array<Record<string, unknown>> = []) =>
  (requestedUid: string) => {
    const targets: Record<
      string,
      { rows: Array<Record<string, unknown>>; column: string; key: string }
    > = {
      [CHALLENGE_UID]: { rows, column: attemptsColumn, key: 'attempts' },
      [USER_STATE_UID]: {
        rows: stateRows,
        column: STATE_FAILED_ATTEMPTS_COLUMN,
        key: 'failedAttempts',
      },
    };
    const target = targets[requestedUid];
    if (!target) {
      throw new Error(`Unexpected uid in mock queryBuilder: ${requestedUid}`);
    }

    let where: Record<string, unknown> = {};
    let change: { key: string; amount: number } | undefined;

    const changeBy = (column: string, amount: number) => {
      if (column !== target.column) {
        throw new Error(
          `Unexpected column in mock queryBuilder: got "${column}", expected "${target.column}"`
        );
      }
      change = { key: target.key, amount };
      return builder;
    };

    const builder = {
      where(condition: Record<string, unknown>) {
        where = { ...where, ...condition };
        return builder;
      },
      increment(column: string, amount = 1) {
        return changeBy(column, amount);
      },
      decrement(column: string, amount = 1) {
        return changeBy(column, -amount);
      },
      async execute() {
        if (!change) {
          throw new Error('Mock queryBuilder only supports increment and decrement');
        }
        let affected = 0;
        for (const row of target.rows) {
          if (matchesWhere(row, where)) {
            row[change.key] = Number(row[change.key] ?? 0) + change.amount;
            affected += 1;
          }
        }
        return affected;
      },
    };

    return builder;
  };

interface FixtureOptions {
  challengeAttemptsColumn?: string;
  /** Merged over `{ enabled: true }` and returned for `strapi.config.get('admin.auth.mfa')`. */
  mfaConfig?: Record<string, unknown>;
  recoveryOverrides?: Record<string, Mock>;
  /** Lets a test swap in a throwing `update` etc. to exercise `disable`'s transaction. */
  userOverrides?: Record<string, Mock>;
  strapiOverrides?: Record<string, unknown>;
}

/**
 * The one fixture for the whole suite. The challenge flow alone touches `admin::user`,
 * `admin::mfa-recovery-code`, `admin::mfa-challenge` and `admin::mfa-event`, so a fixture that
 * throws on any uid but its own cannot serve it — and two fixtures with different notions of the
 * same store would let a test pass against a world the service never sees.
 *
 * Two rules hold throughout, because the security properties under test depend on them:
 *  - every row handed out is a snapshot (`{ ...row }`), never a live reference. That is what
 *    makes a read-then-write implementation racy under `Promise.all` the way it would be against
 *    a real database; sharing one mutable object lets two racing reads see each other's write and
 *    hides exactly the bug these tests exist to catch.
 *  - every conditional write (`updateMany`, `deleteMany`, the attempts increment) evaluates its
 *    `where` against live rows at the moment the statement runs, and reports a true count.
 */
/**
 * The two-factor columns the suites read and write on a user row. They are not columns: the
 * service stores them in `admin::mfa-factor` (the TOTP factor) and `admin::mfa-user-state`, and
 * the fixture's user rows expose them as accessors onto those two stores, so a test can still say
 * `users.get('1')!.mfaSecret = ...` and read back what the service wrote to the tables.
 *
 *  - `mfaSecret`, `mfaEnabledAt`, `mfaLastUsedStep`: the active TOTP factor. Setting a secret
 *    creates it (its `activatedAt` is a staged `mfaEnabledAt`, or now); setting either to null
 *    deletes it. `mfaLastUsedStep` reads the pending factor's watermark while there is no active
 *    one, as the single column did.
 *  - `mfaPendingSecret`: the pending TOTP factor.
 *  - `mfaGraceUntil`, `mfaLockedAt`, `mfaPasskeyChallenge`, `mfaPasskeyChallengeExpiresAt`: the
 *    user state row, created on the first non-null write.
 */
const MFA_VIEW_FIELDS = [
  'mfaSecret',
  'mfaEnabledAt',
  'mfaLastUsedStep',
  'mfaPendingSecret',
  'mfaGraceUntil',
  'mfaLockedAt',
  'mfaPasskeyChallenge',
  'mfaPasskeyChallengeExpiresAt',
] as const;

const STATE_FIELD: Record<string, string> = {
  mfaGraceUntil: 'graceUntil',
  mfaLockedAt: 'lockedAt',
  mfaPasskeyChallenge: 'passkeyRegistrationChallenge',
  mfaPasskeyChallengeExpiresAt: 'passkeyRegistrationChallengeExpiresAt',
};

interface FactorRow {
  id: number;
  userId: number | string;
  type: 'totp' | 'passkey';
  status: 'pending' | 'active';
  secret?: string | null;
  lastUsedStep?: number | string | null;
  activatedAt?: Date | null;
  createdAt: Date;
  [key: string]: unknown;
}

interface StateRow {
  id: number;
  userId: number | string;
  [key: string]: unknown;
}

const buildMfaFixture = (options: FixtureOptions = {}) => {
  const challengeAttemptsColumn = options.challengeAttemptsColumn ?? CHALLENGE_ATTEMPTS_COLUMN;

  // TOTP factors here; passkeys in `passkeyRows` below. `admin::mfa-factor` reads both.
  const totpRows: FactorRow[] = [];
  let nextFactorId = 1000;
  const takeFactorId = () => {
    nextFactorId += 1;
    return nextFactorId - 1;
  };
  const stateRows: StateRow[] = [];
  let nextStateId = 1;
  const takeStateId = () => {
    nextStateId += 1;
    return nextStateId - 1;
  };
  /** The roles `admin::mfa-role-requirement` holds. */
  const requiredRoleIds = new Set<string>();
  /** `mfaEnabledAt` written before the secret, applied when the secret creates the factor. */
  const stagedEnabledAt = new Map<string, Date>();

  const sameUser = (row: { userId: unknown }, id: string) => String(row.userId) === id;
  const totpOf = (id: string, status: 'pending' | 'active') =>
    totpRows.find((row) => sameUser(row, id) && row.status === status);
  const removeTotp = (id: string, status: 'pending' | 'active') => {
    for (let i = totpRows.length - 1; i >= 0; i -= 1) {
      if (sameUser(totpRows[i], id) && totpRows[i].status === status) totpRows.splice(i, 1);
    }
  };
  const stateOf = (id: string) => stateRows.find((row) => sameUser(row, id));

  const readView = (id: string, field: (typeof MFA_VIEW_FIELDS)[number]): unknown => {
    const active = totpOf(id, 'active');
    switch (field) {
      case 'mfaSecret':
        return active?.secret ?? null;
      case 'mfaEnabledAt':
        return active ? (active.activatedAt ?? null) : null;
      case 'mfaLastUsedStep':
        return (active ?? totpOf(id, 'pending'))?.lastUsedStep ?? null;
      case 'mfaPendingSecret':
        return totpOf(id, 'pending')?.secret ?? null;
      default:
        return stateOf(id)?.[STATE_FIELD[field]] ?? null;
    }
  };

  const writeView = (id: string, field: (typeof MFA_VIEW_FIELDS)[number], value: any) => {
    const active = totpOf(id, 'active');
    switch (field) {
      case 'mfaSecret':
        if (value === null || value === undefined) {
          removeTotp(id, 'active');
        } else if (active) {
          active.secret = value;
        } else {
          totpRows.push({
            id: takeFactorId(),
            userId: Number(id),
            type: 'totp',
            status: 'active',
            secret: value,
            lastUsedStep: null,
            activatedAt: stagedEnabledAt.get(id) ?? new Date(),
            createdAt: new Date(),
          });
          stagedEnabledAt.delete(id);
        }
        return;
      case 'mfaEnabledAt':
        if (value === null || value === undefined) {
          stagedEnabledAt.delete(id);
          removeTotp(id, 'active');
        } else if (active) {
          active.activatedAt = value;
        } else {
          stagedEnabledAt.set(id, value);
        }
        return;
      case 'mfaLastUsedStep': {
        const target = active ?? totpOf(id, 'pending');
        if (target) target.lastUsedStep = value;
        return;
      }
      case 'mfaPendingSecret':
        removeTotp(id, 'pending');
        if (value !== null && value !== undefined) {
          totpRows.push({
            id: takeFactorId(),
            userId: Number(id),
            type: 'totp',
            status: 'pending',
            secret: value,
            lastUsedStep: null,
            createdAt: new Date(),
          });
        }
        return;
      default: {
        let state = stateOf(id);
        if (!state) {
          if (value === null || value === undefined) return;
          state = { id: takeStateId(), userId: Number(id), createdAt: new Date() };
          stateRows.push(state);
        }
        state[STATE_FIELD[field]] = value;
      }
    }
  };

  /** A user row whose two-factor fields are accessors onto the stores (see `MFA_VIEW_FIELDS`). */
  const withMfaView = (id: string, row: UserRow): UserRow => {
    const plain: UserRow = {};
    const assigned: Array<[(typeof MFA_VIEW_FIELDS)[number], unknown]> = [];
    for (const [key, value] of Object.entries(row)) {
      const field = MFA_VIEW_FIELDS.find((name) => name === key);
      if (field) assigned.push([field, value]);
      else plain[key] = value;
    }
    for (const field of MFA_VIEW_FIELDS) {
      Object.defineProperty(plain, field, {
        enumerable: true,
        configurable: true,
        get: () => readView(id, field),
        set: (value) => writeView(id, field, value),
      });
    }
    // The secret last, so a staged `mfaEnabledAt` lands on the factor it creates
    assigned.sort(([a], [b]) => Number(a === 'mfaSecret') - Number(b === 'mfaSecret'));
    for (const [field, value] of assigned) plain[field] = value;
    return plain;
  };

  /** A `Map` whose `set` puts the two-factor fields into the stores. */
  class UserStore extends Map<string, UserRow> {
    set(id: string, row: UserRow) {
      return super.set(id, withMfaView(id, row));
    }
  }

  const users = new UserStore();
  users.set('1', {
    id: 1,
    email: 'kai@doe.com',
    password: 'hashed',
  });

  // Only the two attempt counters are ever resolved: their increments and decrements are the
  // statements the service runs below `strapi.db.query`, and they need the physical name.
  const metadataGet = vi.fn((uid: string) => {
    if (uid === CHALLENGE_UID) {
      return { attributes: { attempts: { columnName: challengeAttemptsColumn } } };
    }
    if (uid === USER_STATE_UID) {
      return { attributes: { failedAttempts: { columnName: STATE_FAILED_ATTEMPTS_COLUMN } } };
    }
    throw new Error(`Unexpected metadata lookup in mock: ${uid}`);
  });

  // `load` has no default implementation: only the enforcement-policy suite (which loads roles
  // for a user row that doesn't carry them) ever sets it, via direct assignment on the returned
  // fixture -- the annotation exists purely so that assignment type-checks.
  const userMocks: {
    findOne: Mock;
    update: Mock;
    updateMany: Mock;
    load?: Mock;
  } = {
    // A real `findOne` returns a fresh snapshot, not a live reference into storage — a
    // subsequent write elsewhere must not retroactively change what an in-flight read already
    // observed. Spreading into a new object is what makes a read-then-write mutant in
    // `consumeTotpStep` racy under `Promise.all` the way it would be against a real database;
    // returning the stored object directly let two racing reads silently share one mutable
    // object and see each other's write, masking the exact bug these tests exist to catch.
    // `populate: ['roles']` is honoured on top of that: `enforce` reloads the row itself and
    // always asks for roles, so a snapshot that silently dropped an unpopulated `roles` field
    // would let the enforcement suite pass without ever exercising the real shape.
    findOne: vi.fn(async ({ where, populate }: any) => {
      const row = users.get(String(where.id));
      if (!row) return null;
      const snapshot: UserRow = { ...row };
      if (Array.isArray(populate) && populate.includes('roles')) {
        snapshot.roles = Array.isArray(row.roles)
          ? (row.roles as unknown[]).map((r) => ({ ...(r as object) }))
          : [];
      }
      return snapshot;
    }),
    update: vi.fn(async ({ where, data }: any) => {
      const user = users.get(String(where.id));
      if (!user) return null;
      Object.assign(user, data);
      // A snapshot for the same reason `findOne` returns one: a caller that keeps an update's
      // return value must not be left holding a window onto later writes.
      return { ...user };
    }),
    // The conditional UPDATE every enforcement transition uses (`stampGrace`, `lockAccount`,
    // `unlock`): evaluates `where` against live rows at the moment it runs and reports the true
    // affected count, so a read-then-write mutant is racy here exactly as against a real database.
    // `id` is compared as a string on both sides because the service passes `String(user.id)`.
    //
    // Also `completeEnrolment`'s promotion: `where` there carries the
    // `mfaPendingSecret` value read at the top of the function alongside `id`, so a row that
    // changed underneath (a concurrent `disable`, or any other write) between that read and this
    // call matches nothing and `count` comes back 0.
    updateMany: vi.fn(async ({ where, data }: any) => {
      const { id, ...rest } = where ?? {};
      let count = 0;
      for (const row of users.values()) {
        if (id !== undefined && String(row.id) !== String(id)) continue;
        if (!matchesWhere(row, rest)) continue;
        Object.assign(row, data);
        count += 1;
      }
      return { count };
    }),
    ...options.userOverrides,
  };

  // A real store, not an inert no-op, so a test inspecting `recoveryRows` sees what
  // `issueRecoveryCodes` actually persisted rather than only what it returned.
  // `recoveryOverrides` lets a test swap in a throwing `createMany` to exercise
  // `completeEnrolment`'s ordering guarantee (recovery codes before `mfaEnabledAt`).
  const recoveryRows: RecoveryRow[] = [];
  let nextRecoveryId = 1;
  const recoveryMocks = {
    deleteMany: vi.fn(async ({ where }: any) => {
      let count = 0;
      for (let i = recoveryRows.length - 1; i >= 0; i -= 1) {
        if (matchesWhere(recoveryRows[i], where)) {
          recoveryRows.splice(i, 1);
          count += 1;
        }
      }
      return { count };
    }),
    createMany: vi.fn(async ({ data }: any) => {
      for (const row of data) {
        recoveryRows.push({ id: nextRecoveryId, usedAt: null, ...row });
        nextRecoveryId += 1;
      }
      return { count: data.length };
    }),
    findMany: vi.fn(async ({ where }: any) =>
      recoveryRows
        .filter((r) => r.userId === where.userId && r.usedAt === where.usedAt)
        .map((r) => ({ ...r }))
    ),
    count: vi.fn(
      async ({ where }: any) =>
        recoveryRows.filter((r) => r.userId === where.userId && r.usedAt === where.usedAt).length
    ),
    // `consumeRecoveryCode`'s conditional spend: whoever flips `usedAt` from null wins.
    updateMany: vi.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const row of recoveryRows) {
        if (matchesWhere(row, where)) {
          Object.assign(row, data);
          count += 1;
        }
      }
      return { count };
    }),
    ...options.recoveryOverrides,
  };

  const challenges: ChallengeRow[] = [];
  let nextChallengeId = 1;
  const stepUpMocks = {
    deleteMany: vi.fn(async () => ({ count: 0 })),
    count: vi.fn(async () => 0),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
  };

  const challengeMocks = {
    create: vi.fn(async ({ data }: any) => {
      // `createdAt` is supplied by @strapi/database's timestamps subscriber, which uses
      // `_.defaults` — so it is filled in here unless the caller passed one.
      const row: ChallengeRow = { id: nextChallengeId, createdAt: new Date(), ...data };
      nextChallengeId += 1;
      challenges.push(row);
      return { ...row };
    }),
    findOne: vi.fn(async ({ where }: any) => {
      const row = challenges.find((c) => matchesWhere(c, where));
      return row ? { ...row } : null;
    }),
    deleteMany: vi.fn(async ({ where }: any) => {
      let count = 0;
      for (let i = challenges.length - 1; i >= 0; i -= 1) {
        if (matchesWhere(challenges[i], where)) {
          challenges.splice(i, 1);
          count += 1;
        }
      }
      return { count };
    }),
    count: vi.fn(
      async ({ where }: any = {}) => challenges.filter((c) => matchesWhere(c, where)).length
    ),
    updateMany: vi.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const row of challenges) {
        if (matchesWhere(row, where)) {
          Object.assign(row, data);
          count += 1;
        }
      }
      return { count };
    }),
  };

  const events: EventRow[] = [];
  let nextEventId = 1;
  const eventMocks = {
    create: vi.fn(async ({ data }: any) => {
      const row: EventRow = { id: nextEventId, createdAt: new Date(), ...data };
      nextEventId += 1;
      events.push(row);
      return { ...row };
    }),
    count: vi.fn(
      async ({ where }: any = {}) => events.filter((e) => matchesWhere(e, where)).length
    ),
    // `orderBy` accepts either a single `{ field: direction }` clause or an array of them,
    // evaluated left to right until a clause actually distinguishes two rows. `offset`/`limit` are
    // honoured on top of it -- `pruneEvents` finds the cutoff row with exactly this combination
    // (`ORDER BY createdAt DESC, id DESC OFFSET n LIMIT 1`), and a stub that ignored `offset` could
    // never distinguish "cap not reached yet" from "reached", since both would report the newest
    // row as the cutoff.
    findMany: vi.fn(async ({ where, orderBy, offset, limit }: any = {}) => {
      const matches = events.filter((e) => matchesWhere(e, where)).map((e) => ({ ...e }));
      let clauses: Array<Record<string, string>> = [];
      if (Array.isArray(orderBy)) {
        clauses = orderBy;
      } else if (orderBy) {
        clauses = [orderBy];
      }

      matches.sort((a, b) => {
        for (const clause of clauses) {
          for (const [field, direction] of Object.entries(clause as Record<string, string>)) {
            const left = asComparable(a[field]);
            const right = asComparable(b[field]);
            if (left !== right) {
              return direction === 'desc' ? right - left : left - right;
            }
          }
        }
        return 0;
      });

      const sliced = matches.slice(offset ?? 0);
      return typeof limit === 'number' ? sliced.slice(0, limit) : sliced;
    }),
    // `orderBy` shape mirrors `findMany` above -- `areCodesAcknowledged` asks for it (`createdAt`
    // desc, `id` desc as a tiebreaker for rows created in the same millisecond, which a real
    // store's clock resolution cannot rule out).
    findOne: vi.fn(async ({ where, orderBy }: any = {}) => {
      const matches = events.filter((e) => matchesWhere(e, where)).map((e) => ({ ...e }));
      let clauses: Array<Record<string, string>> = [];
      if (Array.isArray(orderBy)) {
        clauses = orderBy;
      } else if (orderBy) {
        clauses = [orderBy];
      }

      matches.sort((a, b) => {
        for (const clause of clauses) {
          for (const [field, direction] of Object.entries(clause as Record<string, string>)) {
            const left = asComparable(a[field]);
            const right = asComparable(b[field]);
            if (left !== right) {
              return direction === 'desc' ? right - left : left - right;
            }
          }
        }
        return 0;
      });

      return matches[0] ?? null;
    }),
    // Mutates the live rows, not a snapshot, like every other store here: a test has to observe
    // the write through the same `events` array the fixture hands back.
    deleteMany: vi.fn(async ({ where }: any) => {
      let count = 0;
      for (let i = events.length - 1; i >= 0; i -= 1) {
        if (matchesWhere(events[i], where)) {
          events.splice(i, 1);
          count += 1;
        }
      }
      return { count };
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      let count = 0;
      for (const event of events) {
        if (matchesWhere(event, where)) {
          Object.assign(event, data);
          count += 1;
        }
      }
      return { count };
    }),
  };

  // Every row handed out is a snapshot, every write mutates the live array, exactly as
  // the challenge and event stores above. `findMany` honours `where` and `orderBy` (the cap and
  // the list both order by `createdAt` desc, `id` desc); `select` is accepted and ignored.
  const trustedRows: TrustedRow[] = [];
  let nextTrustedId = 1;
  const trustedMocks = {
    create: vi.fn(async ({ data }: any) => {
      const row: TrustedRow = {
        id: nextTrustedId,
        createdAt: new Date(),
        deviceId: null,
        deviceName: null,
        lastUsedAt: null,
        ...data,
      };
      nextTrustedId += 1;
      trustedRows.push(row);
      return { ...row };
    }),
    findOne: vi.fn(async ({ where }: any) => {
      const row = trustedRows.find((r) => matchesWhere(r, where));
      return row ? { ...row } : null;
    }),
    findMany: vi.fn(async ({ where, orderBy }: any = {}) =>
      applyOrderBy(
        trustedRows.filter((r) => matchesWhere(r, where)),
        orderBy
      ).map((r) => ({ ...r }))
    ),
    update: vi.fn(async ({ where, data }: any) => {
      const row = trustedRows.find((r) => matchesWhere(r, where));
      if (!row) return null;
      Object.assign(row, data);
      return { ...row };
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const rows = trustedRows.filter((r) => matchesWhere(r, where));
      for (const row of rows) Object.assign(row, data);
      return { count: rows.length };
    }),
    deleteMany: vi.fn(async ({ where }: any) => {
      let count = 0;
      for (let i = trustedRows.length - 1; i >= 0; i -= 1) {
        if (matchesWhere(trustedRows[i], where)) {
          trustedRows.splice(i, 1);
          count += 1;
        }
      }
      return { count };
    }),
    count: vi.fn(
      async ({ where }: any = {}) => trustedRows.filter((r) => matchesWhere(r, where)).length
    ),
  };

  // `findMany` honours `where` and `orderBy` (the list orders by `createdAt` desc, `id` desc);
  // `select` is accepted and ignored.
  const passkeyRows: PasskeyRowFixture[] = [];
  let nextPasskeyId = 1;
  const passkeyMocks = {
    create: vi.fn(async ({ data }: any) => {
      const row: PasskeyRowFixture = {
        id: nextPasskeyId,
        createdAt: new Date(),
        transports: null,
        lastUsedAt: null,
        ...data,
      };
      nextPasskeyId += 1;
      passkeyRows.push(row);
      return { ...row };
    }),
    findOne: vi.fn(async ({ where }: any) => {
      const row = passkeyRows.find((r) => matchesWhere(r, where));
      return row ? { ...row } : null;
    }),
    findMany: vi.fn(async ({ where, orderBy }: any = {}) =>
      applyOrderBy(
        passkeyRows.filter((r) => matchesWhere(r, where)),
        orderBy
      ).map((r) => ({ ...r }))
    ),
    update: vi.fn(async ({ where, data }: any) => {
      const row = passkeyRows.find((r) => matchesWhere(r, where));
      if (!row) return null;
      Object.assign(row, data);
      return { ...row };
    }),
    deleteMany: vi.fn(async ({ where }: any) => {
      let count = 0;
      for (let i = passkeyRows.length - 1; i >= 0; i -= 1) {
        if (matchesWhere(passkeyRows[i], where)) {
          passkeyRows.splice(i, 1);
          count += 1;
        }
      }
      return { count };
    }),
    count: vi.fn(
      async ({ where }: any = {}) => passkeyRows.filter((r) => matchesWhere(r, where)).length
    ),
  };

  /**
   * `admin::mfa-factor` over both stores. A passkey row a test pushes without `type`/`status` reads
   * as an active passkey. Reads match a view of the row; writes mutate the stored row.
   */
  const factorView = (row: Record<string, unknown>) =>
    'type' in row ? row : { type: 'passkey', status: 'active', ...row };
  const allFactors = (): Array<Record<string, unknown>> => [...totpRows, ...passkeyRows];
  const matchingFactors = (where: any) =>
    allFactors().filter((r) => matchesWhere(factorView(r), where));
  const factorMocks = {
    create: vi.fn(async ({ data }: any) => {
      if (data.type === 'passkey') return passkeyMocks.create({ data });
      const row: FactorRow = {
        id: takeFactorId(),
        createdAt: new Date(),
        lastUsedStep: null,
        ...data,
      };
      totpRows.push(row);
      return { ...row };
    }),
    findOne: vi.fn(async ({ where, orderBy }: any) => {
      const [row] = applyOrderBy(matchingFactors(where), orderBy);
      return row ? { ...factorView(row) } : null;
    }),
    findMany: vi.fn(async ({ where, orderBy }: any = {}) =>
      applyOrderBy(matchingFactors(where), orderBy).map((r) => ({ ...factorView(r) }))
    ),
    count: vi.fn(async ({ where }: any = {}) => matchingFactors(where).length),
    update: vi.fn(async ({ where, data }: any) => {
      const [row] = matchingFactors(where);
      if (!row) return null;
      Object.assign(row, data);
      return { ...row };
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const rows = matchingFactors(where);
      for (const row of rows) Object.assign(row, data);
      return { count: rows.length };
    }),
    deleteMany: vi.fn(async ({ where }: any) => {
      let count = 0;
      for (const store of [totpRows, passkeyRows] as Array<Array<Record<string, unknown>>>) {
        for (let i = store.length - 1; i >= 0; i -= 1) {
          if (matchesWhere(factorView(store[i]), where)) {
            store.splice(i, 1);
            count += 1;
          }
        }
      }
      return { count };
    }),
  };

  // `admin::mfa-user-state`: `userId` is unique, as the column is
  const stateMocks = {
    create: vi.fn(async ({ data }: any) => {
      if (stateRows.some((row) => String(row.userId) === String(data.userId))) {
        throw new Error('UNIQUE constraint failed: strapi_admin_mfa_user_states.user_id');
      }
      const row: StateRow = { id: takeStateId(), createdAt: new Date(), ...data };
      stateRows.push(row);
      return { ...row };
    }),
    findOne: vi.fn(async ({ where }: any) => {
      const row = stateRows.find((r) => matchesWhere(r, where));
      return row ? { ...row } : null;
    }),
    findMany: vi.fn(async ({ where }: any = {}) =>
      stateRows.filter((r) => matchesWhere(r, where)).map((r) => ({ ...r }))
    ),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const rows = stateRows.filter((r) => matchesWhere(r, where));
      for (const row of rows) Object.assign(row, data);
      return { count: rows.length };
    }),
    deleteMany: vi.fn(async ({ where }: any) => {
      let count = 0;
      for (let i = stateRows.length - 1; i >= 0; i -= 1) {
        if (matchesWhere(stateRows[i], where)) {
          stateRows.splice(i, 1);
          count += 1;
        }
      }
      return { count };
    }),
  };

  const requirementMocks = {
    findMany: vi.fn(async () =>
      Array.from(requiredRoleIds, (roleId) => ({ roleId: Number(roleId) }))
    ),
  };

  const challengeQueryBuilder = buildChallengeQueryBuilder(
    challenges,
    challengeAttemptsColumn,
    stateRows
  );

  // Depth, not a boolean: `issueRecoveryCodes`' transaction nests inside `completeEnrolment`'s.
  let transactionDepth = 0;

  const strapiBase = {
    config: {
      get: vi.fn((path: string, defaultValue?: unknown) => {
        if (path === 'admin.auth.mfa') return { enabled: true, ...options.mfaConfig };
        // Keys the trusted-device password binding
        if (path === 'admin.auth.secret') return AUTH_SECRET;
        return defaultValue;
      }),
    },
    features: { future: { isEnabled: vi.fn(() => true) } },
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    // `notify`'s eventHub emit is unconditional and synchronous -- every test that reaches a
    // `challenge_failed` fallthrough (the whole challenge-lifecycle suite included) now goes
    // through it, so a real mock has to be here unconditionally, not only in the tests that
    // are actually about `notify`.
    // `emit` returns a promise in the real hub, and `notify` attaches a `.catch` to it.
    eventHub: { emit: vi.fn(async () => {}) },
    // The admin session origin, for the removals that sign other devices out when the last factor
    // goes: nothing to list, and every eviction succeeds. Suites asserting on it bring their own.
    sessionManager: Object.assign(
      vi.fn(() => ({
        listSessions: vi.fn(async () => []),
        findSession: vi.fn(async () => null),
        invalidateOtherFamilies: vi.fn(async () => {}),
        invalidateRefreshToken: vi.fn(async () => {}),
      })),
      { hasOrigin: vi.fn(() => true) }
    ),
    // Same reasoning for the fire-and-forget email half of `notify`: a resolving default means
    // every incidental notify (e.g. a challenge_failed-adjacent enrolment test) settles quietly
    // instead of logging a caught error nobody asked about. Tests about `notify` itself override
    // this via `strapiOverrides`.
    plugin: vi.fn(() => ({
      service: vi.fn(() => ({ sendTemplatedEmail: vi.fn().mockResolvedValue(undefined) })),
    })),
    db: {
      query: vi.fn((uid: string) => {
        switch (uid) {
          case USER_UID:
            return userMocks;
          case RECOVERY_UID:
            return recoveryMocks;
          case CHALLENGE_UID:
            return challengeMocks;
          case EVENT_UID:
            return eventMocks;
          case TRUSTED_UID:
            return trustedMocks;
          case FACTOR_UID:
            return factorMocks;
          case USER_STATE_UID:
            return stateMocks;
          case ROLE_REQUIREMENT_UID:
            return requirementMocks;
          // The step-up tokens have their own suite (`mfa-step-up.vitest.test.ts`): here they are
          // only ever purged or swept, of an empty table
          case 'admin::mfa-step-up':
            return stepUpMocks;
          // The admin scope of `core_store`, answered from the suite's `strapi.store` double
          case 'strapi::core-store':
            return coreStoreShim(strapi);
          default:
            throw new Error(`Unexpected query uid in mock: ${uid}`);
        }
      }),
      queryBuilder: vi.fn(challengeQueryBuilder),
      metadata: { get: metadataGet },
      // A real commit/rollback, not a bare pass-through: `disable` wraps its whole teardown in
      // one transaction specifically so a failure on the last statement (the user update) undoes
      // the deletes before it rather than stranding the account mid-teardown. Proving that
      // requires the mock to actually roll back on a thrown callback -- snapshot every store this
      // suite touches before running the callback, and restore them all wholesale if it rejects.
      // On success nothing extra happens:
      // the stores already hold whatever the callback wrote, exactly like a committed transaction.
      // `recordEvent` skips its prune while a transaction is open, because on Postgres and MySQL a
      // failed statement there poisons the whole transaction. Tracked for real rather than stubbed
      // `false`, so the skip is exercised by every suite that writes inside one.
      inTransaction() {
        return transactionDepth > 0;
      },
      transaction: vi.fn(async (run: (args: { trx: unknown }) => Promise<unknown>) => {
        transactionDepth += 1;
        // The plain columns only: the two-factor fields are restored with their stores below
        const plainColumns = (row: UserRow) =>
          Object.fromEntries(
            Object.entries(row).filter(
              ([key]) => !(MFA_VIEW_FIELDS as readonly string[]).includes(key)
            )
          );
        const usersSnapshot = new Map(
          Array.from(users.entries(), ([id, row]) => [id, plainColumns(row)])
        );
        const recoverySnapshot = recoveryRows.map((row) => ({ ...row }));
        const challengesSnapshot = challenges.map((row) => ({ ...row }));
        const eventsSnapshot = events.map((row) => ({ ...row }));
        const trustedSnapshot = trustedRows.map((row) => ({ ...row }));
        const passkeySnapshot = passkeyRows.map((row) => ({ ...row }));
        const totpSnapshot = totpRows.map((row) => ({ ...row }));
        const stateSnapshot = stateRows.map((row) => ({ ...row }));

        try {
          return await run({ trx: {} });
        } catch (error) {
          users.clear();
          for (const [id, row] of usersSnapshot) users.set(id, row);
          recoveryRows.splice(0, recoveryRows.length, ...recoverySnapshot);
          challenges.splice(0, challenges.length, ...challengesSnapshot);
          events.splice(0, events.length, ...eventsSnapshot);
          trustedRows.splice(0, trustedRows.length, ...trustedSnapshot);
          passkeyRows.splice(0, passkeyRows.length, ...passkeySnapshot);
          totpRows.splice(0, totpRows.length, ...totpSnapshot);
          stateRows.splice(0, stateRows.length, ...stateSnapshot);
          throw error;
        } finally {
          transactionDepth -= 1;
        }
      }),
    },
  };

  // `strapiOverrides` introduces keys `strapiBase` above doesn't have (`store`, `ee`, ...) for
  // suites that need them -- plain object spread would type-check `strapi` as `strapiBase` alone
  // and silently reject reading those keys back off the fixture, so the merge is typed explicitly
  // to keep both the known shape and the overrides' own keys.
  const strapi: typeof strapiBase & Record<string, unknown> = {
    ...strapiBase,
    ...options.strapiOverrides,
  };

  return {
    strapi,
    users,
    userMocks,
    metadataGet,
    recoveryRows,
    recoveryMocks,
    challenges,
    events,
    eventMocks,
    trustedRows,
    trustedMocks,
    passkeyRows,
    passkeyMocks,
    totpRows,
    stateRows,
    factorMocks,
    stateMocks,
    requiredRoleIds,
  };
};

/** Adapter keeping the enrolment suite's call shape onto the merged fixture above. */
const buildStrapi = (
  overrides: Record<string, unknown> = {},
  recoveryOverrides: {
    deleteMany?: Mock;
    createMany?: Mock;
    findMany?: Mock;
    count?: Mock;
  } = {}
) =>
  buildMfaFixture({
    recoveryOverrides: recoveryOverrides as Record<string, Mock>,
    strapiOverrides: overrides,
  });

const defaultDeps = (strapi: unknown) => ({
  strapi: strapi as unknown as Core.Strapi,
  encryption: { encrypt: (v: string) => `enc:${v}`, decrypt: (v: string) => v.slice(4) },
  // `hashPassword` is exercised for real here because `completeEnrolment` now issues recovery
  // codes on its way to success, which hashes each one with it.
  auth: { validatePassword: async () => true, hashPassword: async (v: string) => `h:${v}` },
});

describe('mfa service: enrolment', () => {
  test('canEncryptSecrets reports whether a secret could be stored at all', () => {
    const { strapi } = buildStrapi();
    const withKey = createMfaService(defaultDeps(strapi));
    const withoutKey = createMfaService({
      ...defaultDeps(strapi),
      encryption: { encrypt: () => null, decrypt: () => null },
    });

    expect(withKey.canEncryptSecrets()).toBe(true);
    expect(withoutKey.canEncryptSecrets()).toBe(false);
  });

  test('refuses to issue a secret when the encryption key is missing', async () => {
    const { strapi } = buildStrapi();
    const service = createMfaService({
      strapi: strapi as unknown as Core.Strapi,
      encryption: { encrypt: () => null, decrypt: () => null },
      auth: { validatePassword: async () => true, hashPassword: async (v: string) => v },
    });

    await expect(service.beginEnrolment('1')).rejects.toThrow(/encryption key/i);
  });

  test('assertEnrolmentPossible refuses without the encryption key, before any step-up is spent', async () => {
    const { strapi } = buildStrapi();
    const service = createMfaService({
      strapi: strapi as unknown as Core.Strapi,
      encryption: { encrypt: () => null, decrypt: () => null },
      auth: { validatePassword: async () => true, hashPassword: async (v: string) => v },
    });

    await expect(service.assertEnrolmentPossible('1')).rejects.toThrow(/encryption key/i);
  });

  test('stores the secret encrypted, pending, and leaves enrolment inactive', async () => {
    const { strapi, users } = buildStrapi();
    const service = createMfaService(defaultDeps(strapi));

    const result = await service.beginEnrolment('1');

    expect(result.secret).toMatch(/^[A-Z2-7]+$/);
    expect(result.otpauthUri).toContain('otpauth://totp/');
    const stored = users.get('1')!;
    // Pending, not active: `mfaSecret` stays null until `completeEnrolment` promotes it.
    expect(String(stored.mfaPendingSecret)).toMatch(/^enc:/);
    expect(stored.mfaSecret).toBeNull();
    expect(stored.mfaEnabledAt).toBeNull();
  });

  // `beginEnrolment` gates on an active TOTP factor *with a secret*. A tampered row (active, no
  // secret) cannot verify a code, so demanding one before re-enrolling would leave that account with
  // no path back but the CLI reset or a recovery code.
  test('allows re-enrolment for an active TOTP factor with no secret, no code required', async () => {
    const { strapi, users, totpRows } = buildStrapi();
    const activatedAt = new Date('2026-01-01T00:00:00.000Z');
    totpRows.push({
      id: 1,
      userId: 1,
      type: 'totp',
      status: 'active',
      secret: null,
      activatedAt,
      createdAt: activatedAt,
    });

    const service = createMfaService(defaultDeps(strapi));

    await expect(service.beginEnrolment('1')).resolves.toEqual(
      expect.objectContaining({
        secret: expect.stringMatching(/^[A-Z2-7]+$/),
        otpauthUri: expect.stringContaining('otpauth://totp/'),
      })
    );
    // A fresh pending factor, and the active row left as it was
    expect(String(users.get('1')!.mfaPendingSecret)).toMatch(/^enc:/);
    expect(totpRows.find((row) => row.status === 'active')).toMatchObject({
      secret: null,
      activatedAt,
    });
  });

  test('begins enrolment successfully for a never-enrolled user', async () => {
    const { strapi, users } = buildStrapi();
    const service = createMfaService(defaultDeps(strapi));

    await expect(service.beginEnrolment('1')).resolves.toEqual(
      expect.objectContaining({
        secret: expect.stringMatching(/^[A-Z2-7]+$/),
        otpauthUri: expect.stringContaining('otpauth://totp/'),
      })
    );
    expect(users.get('1')!.mfaEnabledAt).toBeNull();
  });

  test('activates enrolment only after a valid code and records the consumed step', async () => {
    const { strapi, users, recoveryRows } = buildStrapi();
    const service = createMfaService(defaultDeps(strapi));

    const { secret } = await service.beginEnrolment('1');
    const code = generateTotp({ secret: base32Decode(secret) });

    const result = await service.completeEnrolment('1', code);

    const stored = users.get('1')!;
    expect(stored.mfaEnabledAt).toBeInstanceOf(Date);
    expect(Number(stored.mfaLastUsedStep)).toBeGreaterThan(0);
    // Config-sized, and persisted rather than only returned.
    expect(result.recoveryCodes).toHaveLength(MFA_DEFAULTS.recoveryCodeCount);
    expect(recoveryRows).toHaveLength(MFA_DEFAULTS.recoveryCodeCount);
  });

  test('a recovery-code write failure during completeEnrolment leaves the user unenrolled and propagates', async () => {
    const { strapi, users } = buildStrapi(
      {},
      {
        createMany: vi.fn(async () => {
          throw new Error('constraint violation');
        }),
      }
    );
    const service = createMfaService(defaultDeps(strapi));

    const { secret } = await service.beginEnrolment('1');
    const code = generateTotp({ secret: base32Decode(secret) });

    // `mfaEnabledAt` must never be set on this path: `issueRecoveryCodes` is called before it,
    // specifically so a storage failure here leaves the user free to retry rather than enrolled
    // with an empty, unrecoverable recovery-code set. The promotion itself never ran either --
    // `mfaSecret` stays null and `mfaPendingSecret` is still exactly what `beginEnrolment` wrote,
    // matching the ordering guarantee documented at the top of the promotion in `completeEnrolment`.
    await expect(service.completeEnrolment('1', code)).rejects.toThrow(/constraint violation/);
    expect(users.get('1')!.mfaEnabledAt).toBeNull();
    expect(users.get('1')!.mfaSecret).toBeNull();
    expect(users.get('1')!.mfaPendingSecret).toBe(`enc:${secret}`);
  });

  test('rejects an invalid code and leaves enrolment inactive', async () => {
    const { strapi, users } = buildStrapi();
    const service = createMfaService(defaultDeps(strapi));

    await service.beginEnrolment('1');
    await expect(service.completeEnrolment('1', '000000')).rejects.toThrow(/invalid/i);
    expect(users.get('1')!.mfaEnabledAt).toBeNull();
  });

  test('treats an undecryptable secret as a recoverable per-user fault', async () => {
    const { strapi, users } = buildStrapi();
    users.get('1')!.mfaSecret = 'enc:garbage';
    users.get('1')!.mfaEnabledAt = new Date();

    const service = createMfaService({
      strapi: strapi as unknown as Core.Strapi,
      encryption: { encrypt: (v: string) => `enc:${v}`, decrypt: () => null },
      auth: { validatePassword: async () => true, hashPassword: async (v: string) => v },
    });

    await expect(service.verifyTotpForUser('1', '123456')).rejects.toThrow(/could not be read/i);
  });

  test('treats a decrypt that throws (malformed stored value) as the same recoverable per-user fault', async () => {
    const { strapi, users } = buildStrapi();
    users.get('1')!.mfaSecret = 'v0:truncated';
    users.get('1')!.mfaEnabledAt = new Date();

    const service = createMfaService({
      strapi: strapi as unknown as Core.Strapi,
      encryption: {
        encrypt: (v: string) => `enc:${v}`,
        decrypt() {
          // Mirrors the real encryption service, which throws for an unsupported version tag or
          // a malformed value instead of returning null — see services/encryption.ts.
          throw new Error('Unsupported encryption version: v0');
        },
      },
      auth: { validatePassword: async () => true, hashPassword: async (v: string) => v },
    });

    await expect(service.verifyTotpForUser('1', '123456')).rejects.toThrow(/could not be read/i);
  });

  test('the replay guard rejects a second, sequential attempt to consume the same step', async () => {
    const { strapi, users } = buildStrapi();
    // The watermark lives on the active TOTP factor
    users.get('1')!.mfaSecret = 'enc:secret';
    const service = createMfaService(defaultDeps(strapi));

    const step = 123456;
    const first = await service.consumeTotpStep('1', step);
    const second = await service.consumeTotpStep('1', step);

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(Number(users.get('1')!.mfaLastUsedStep)).toBe(step);
  });

  test('the replay guard allows only one winner when two requests race for the same step', async () => {
    const { strapi, users } = buildStrapi();
    // The watermark lives on the active TOTP factor
    users.get('1')!.mfaSecret = 'enc:secret';
    const service = createMfaService(defaultDeps(strapi));

    const step = 123456;
    const [a, b] = await Promise.all([
      service.consumeTotpStep('1', step),
      service.consumeTotpStep('1', step),
    ]);

    // Exactly one of the two racing calls may win — a read-then-write implementation would let
    // both see the pre-write state and both return true.
    expect([a, b].sort()).toEqual([false, true]);
    expect(Number(users.get('1')!.mfaLastUsedStep)).toBe(step);
  });

  test('a fresh enrolment writes the secret to mfaPendingSecret and leaves mfaSecret null', async () => {
    const { strapi, users } = buildStrapi();
    const service = createMfaService(defaultDeps(strapi));

    const { secret } = await service.beginEnrolment('1');

    const row = users.get('1')!;
    expect(row.mfaPendingSecret).toBe(`enc:${secret}`);
    expect(row.mfaSecret).toBeNull();
    expect(row.mfaEnabledAt).toBeNull();
  });

  test('completing a fresh enrolment promotes the pending secret and reports replaced: false', async () => {
    const { strapi, users } = buildStrapi();
    const service = createMfaService(defaultDeps(strapi));
    const { secret } = await service.beginEnrolment('1');
    const code = generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 });

    const result = await service.completeEnrolment('1', code);

    expect(result.replaced).toBe(false);
    expect(result.recoveryCodes).toHaveLength(MFA_DEFAULTS.recoveryCodeCount);
    const row = users.get('1')!;
    expect(row.mfaSecret).toBe(`enc:${secret}`);
    expect(row.mfaPendingSecret).toBeNull();
    expect(row.mfaEnabledAt).toBeInstanceOf(Date);
  });

  // `bcryptjs.compare(pw, null)` rejects rather than returning false, so an SSO-only
  // administrator (no local password) reaching a password check unguarded gets a 500 from every
  // MFA self-service route instead of a clean refusal. `security-settings.ts` guards the
  // identical case.
  describe('an account with no local password', () => {
    const ssoOnly = () => {
      const { strapi, users } = buildStrapi();
      users.get('1')!.password = null;
      return createMfaService({
        ...defaultDeps(strapi),
        auth: {
          async validatePassword() {
            throw new Error('Illegal arguments: string, object');
          },
          hashPassword: async (v: string) => `h:${v}`,
        },
      });
    };

    test('is refused by assertEnrolmentPossible with an actionable message, not a 500', async () => {
      await expect(ssoOnly().assertEnrolmentPossible('1')).rejects.toMatchObject({
        message: expect.stringMatching(/no local password/i),
        details: { code: 'MFA_NO_LOCAL_PASSWORD' },
      });
    });
  });

  test('completing without a pending secret is rejected', async () => {
    const { strapi } = buildStrapi();
    const service = createMfaService(defaultDeps(strapi));

    await expect(service.completeEnrolment('1', '123456')).rejects.toThrow(
      /no enrolment in progress/i
    );
  });

  // Promotion must not be read-then-write: reading `user` at the top of `completeEnrolment` and
  // writing its `mfaPendingSecret` back as `mfaSecret` after `issueRecoveryCodes` resolves leaves
  // a window in which a `disable` is silently undone -- the account comes back enrolled on the
  // very secret `disable` just abandoned. `createMany` is the hook: it runs, awaited, between the
  // read and the promotion write, so mutating the row there stands in for a concurrent `disable`
  // landing in exactly that gap.
  test('a disable landing between the read and the promotion write is not undone, and mfaSecret stays null', async () => {
    const { strapi, users } = buildStrapi(
      {},
      {
        createMany: vi.fn(async () => {
          users.get('1')!.mfaPendingSecret = null;
          return { count: 0 };
        }),
      }
    );
    const service = createMfaService(defaultDeps(strapi));
    const { secret } = await service.beginEnrolment('1');
    const code = generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 });

    await expect(service.completeEnrolment('1', code)).rejects.toThrow(/no enrolment in progress/i);

    // The promotion is refused and no secret is activated. `mfaPendingSecret` is deliberately
    // not asserted: the real `disable` this stands in for runs in its own transaction, but the
    // hook writes inside ours, so this harness's rollback undoes it. What the product guarantees
    // -- the racing write is never silently reversed into an enrolment -- is `mfaSecret`.
    expect(users.get('1')!.mfaSecret).toBeNull();
  });

  describe('replacing an authenticator', () => {
    const enrol = async () => {
      const { strapi, users, recoveryRows, events } = buildStrapi();
      const service = createMfaService(defaultDeps(strapi));
      const { secret } = await service.beginEnrolment('1');
      const first = await service.completeEnrolment(
        '1',
        generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 })
      );
      return {
        strapi,
        users,
        recoveryRows,
        events,
        service,
        secret,
        firstCodes: first.recoveryCodes,
      };
    };

    // The controller spends a step-up for `mfa.enrol` first, which an enrolled account obtains
    // only with a second factor; the service no longer asks for a code of its own.
    test('an enrolled user starts a replacement without presenting a code to the service', async () => {
      const { service, users } = await enrol();

      await service.beginEnrolment('1');

      expect(users.get('1')!.mfaPendingSecret).toMatch(/^enc:/);
    });

    // The recovery codes and the promotion have to land or fail together. `issueRecoveryCodes`
    // deletes the existing set before writing the new one and opens a transaction of its own; if
    // that committed independently and the promotion then failed, this user would keep their old
    // working authenticator while every recovery code had been rotated to values the errored
    // response never returned -- a live second factor with no usable way back in. The promotion
    // is the one factor `updateMany` that writes `status: 'active'`, so failing exactly that
    // statement puts the failure after the codes are written and before the factor is swapped.
    test('a failed promotion rolls the recovery codes back rather than rotating them into the void', async () => {
      const { service, strapi, users, recoveryRows } = await enrol();

      const originalHashes = recoveryRows.map((row) => row.codeHash);
      const originalSecret = users.get('1')!.mfaSecret;
      expect(originalHashes.length).toBeGreaterThan(0);

      const now = Date.now() + 60_000;
      vi.useFakeTimers({ now });
      try {
        const { secret: pending } = await service.beginEnrolment('1');

        const updateMany = (strapi.db.query('admin::mfa-factor') as { updateMany: Mock })
          .updateMany;
        const real = updateMany.getMockImplementation()!;
        updateMany.mockImplementation(async (args: { data?: Record<string, unknown> }) => {
          if (args?.data?.status === 'active') {
            throw new Error('promotion failed');
          }
          return real(args);
        });

        vi.advanceTimersByTime(30_000);
        const next = generateTotp({ secret: base32Decode(pending), step: 30, digits: 6 });

        await expect(service.completeEnrolment('1', next)).rejects.toThrow(/promotion failed/i);

        updateMany.mockImplementation(real);
      } finally {
        vi.useRealTimers();
      }

      // The old authenticator still works, so the codes that pair with it must still be on file.
      expect(users.get('1')!.mfaSecret).toBe(originalSecret);
      expect(recoveryRows.map((row) => row.codeHash)).toEqual(originalHashes);
    });

    /**
     * `verify` is a credential check like any other: the pending secret is guessable in six
     * digits, and the only other bound is the route limiter, whose key collapses to
     * `unknownEmail:<path>:<ip>` and so bounds an address rather than an account. Without these
     * two, a session-only attacker can grind a victim's in-progress enrolment inside the window
     * between the QR code appearing and the victim typing their own code, and nothing about it
     * reaches the account's notices, its audit trail or its throttle.
     */
    describe('verify is throttled and recorded like every other code check', () => {
      const beginFresh = async () => {
        const { strapi, users, events, stateRows } = buildStrapi();
        const service = createMfaService(defaultDeps(strapi));
        await service.beginEnrolment('1');
        return { service, users, events, stateRows };
      };

      test('a wrong code is counted against the account, not just rejected', async () => {
        const { service, users, events, stateRows } = await beginFresh();

        await expect(service.completeEnrolment('1', '000000')).rejects.toThrow(/invalid code/i);
        // The panel translates by this code; the English message is only the fallback.
        await expect(service.completeEnrolment('1', '000000')).rejects.toMatchObject({
          details: { code: 'MFA_INVALID_CODE' },
        });

        expect(failedAttemptsOf(stateRows, '1')).toBe(2);
        // Counted on the state row only: a setup typo writes no event row of any type
        expect(events).toHaveLength(0);
        // Still mid-enrolment: a wrong code costs an attempt, not the pending secret.
        expect(users.get('1')!.mfaPendingSecret).not.toBeNull();
        expect(users.get('1')!.mfaEnabledAt).toBeNull();
      });

      test('an account already over its window cannot keep guessing', async () => {
        const { service, events, stateRows } = await beginFresh();
        setAttemptWindow(stateRows, '1', MFA_DEFAULTS.maxUserAttempts);

        await expect(service.completeEnrolment('1', '000000')).rejects.toBeInstanceOf(
          errors.RateLimitError
        );

        // Refused before anything was spent, so a throttled request cannot itself deepen the hole.
        expect(failedAttemptsOf(stateRows, '1')).toBe(MFA_DEFAULTS.maxUserAttempts);
        expect(events).toHaveLength(0);
      });

      // A typo while scanning the QR code is the user's own action, not a security event: it must
      // not raise the notice at the next login or sit in Recent security events (Product, round 4).
      test('a wrong setup code counts against the account but never reaches the notice or events list', async () => {
        const { service } = await beginFresh();

        for (let i = 0; i < MFA_DEFAULTS.maxUserAttempts; i += 1) {
          await expect(service.completeEnrolment('1', '000000')).rejects.toThrow(/invalid code/i);
        }

        expect(await service.isAccountThrottled('1')).toBe(true);
        expect(await service.unseenEvents('1')).toEqual([]);
        expect(await service.recentEvents('1')).toEqual([]);
      });
    });

    test('a valid TOTP code starts a replacement while the active secret keeps working', async () => {
      const { service, users, secret } = await enrol();
      // Step forward so the replacement code is not the one already consumed by enrolment.
      const now = Date.now() + 60_000;
      vi.useFakeTimers({ now });
      try {
        const next = await service.beginEnrolment('1');

        const row = users.get('1')!;
        expect(row.mfaSecret).toBe(`enc:${secret}`);
        expect(row.mfaPendingSecret).toBe(`enc:${next.secret}`);
        expect(row.mfaEnabledAt).toBeInstanceOf(Date);
        expect(await service.isEnrolled('1')).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    test('verifying the replacement promotes it, voids the old recovery codes and reports replaced: true', async () => {
      const { service, users, recoveryRows, firstCodes } = await enrol();
      const now = Date.now() + 60_000;
      vi.useFakeTimers({ now });
      try {
        const next = await service.beginEnrolment('1');

        // A second step forward, even though this code comes from a different secret:
        // `consumeTotpStep`'s replay guard is account-wide, not per-secret, so the step
        // `beginEnrolment` just spent is spent for the new secret too.
        vi.setSystemTime(now + 60_000);
        const newCode = generateTotp({ secret: base32Decode(next.secret), step: 30, digits: 6 });
        const result = await service.completeEnrolment('1', newCode);

        expect(result.replaced).toBe(true);
        expect(result.recoveryCodes).toHaveLength(MFA_DEFAULTS.recoveryCodeCount);
        expect(result.recoveryCodes).not.toEqual(firstCodes);
        const row = users.get('1')!;
        expect(row.mfaSecret).toBe(`enc:${next.secret}`);
        expect(row.mfaPendingSecret).toBeNull();
        // Every stored hash belongs to the new set: none of the first set's rows survive.
        expect(recoveryRows).toHaveLength(MFA_DEFAULTS.recoveryCodeCount);
        expect(recoveryRows.every((r) => r.usedAt === null)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    test('a code from the OLD secret does not verify the replacement', async () => {
      const { service, secret } = await enrol();
      const now = Date.now() + 60_000;
      vi.useFakeTimers({ now });
      try {
        await service.beginEnrolment('1');
        vi.setSystemTime(now + 60_000);
        const oldSecretCode = generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 });

        await expect(service.completeEnrolment('1', oldSecretCode)).rejects.toThrow(
          /invalid code/i
        );
      } finally {
        vi.useRealTimers();
      }
    });

    test('disable clears the pending secret too', async () => {
      const { service, users } = await enrol();
      const now = Date.now() + 60_000;
      vi.useFakeTimers({ now });
      try {
        await service.beginEnrolment('1');
        await service.disable('1');
        expect(users.get('1')!.mfaPendingSecret).toBeNull();
        expect(users.get('1')!.mfaSecret).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    test('a completed replacement revokes every trusted device; a first enrolment touches none', async () => {
      const stored = { trustedDevices: { enabled: true, days: 30 } };
      const store = vi.fn(() => ({ get: vi.fn(async () => stored), set: vi.fn() }));
      const { strapi, trustedRows, users } = buildStrapi({ store });
      users.set('2', { id: 2, email: 'other@doe.com', password: 'hashed' });
      const service = createMfaService(defaultDeps(strapi));

      // First enrolment: nothing to revoke, and the row created before it must survive.
      const { secret } = await service.beginEnrolment('1');
      await service.completeEnrolment(
        '1',
        generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 })
      );
      await service.trustDevice('1', {});
      await service.trustDevice('2', {});
      expect(trustedRows).toHaveLength(2);

      // Replacement: a current code starts it, a code from the pending secret completes it.
      const now = Date.now() + 60_000;
      vi.useFakeTimers({ now });
      try {
        const replacement = await service.beginEnrolment('1');
        vi.setSystemTime(now + 60_000);
        const result = await service.completeEnrolment(
          '1',
          generateTotp({ secret: base32Decode(replacement.secret), step: 30, digits: 6 })
        );
        expect(result.replaced).toBe(true);
      } finally {
        vi.useRealTimers();
      }

      expect(trustedRows.map((r) => String(r.userId))).toEqual(['2']);
    });

    test('a failing trust clear rolls back the promotion, leaving the old authenticator in place', async () => {
      const stored = { trustedDevices: { enabled: true, days: 30 } };
      const store = vi.fn(() => ({ get: vi.fn(async () => stored), set: vi.fn() }));
      const fixture = buildStrapi({ store });
      const { strapi, users, trustedRows } = fixture;
      const service = createMfaService(defaultDeps(strapi));

      // First enrolment, then a trust granted against it.
      const { secret } = await service.beginEnrolment('1');
      await service.completeEnrolment(
        '1',
        generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 })
      );
      await service.trustDevice('1', {});
      const previousSecret = users.get('1')!.mfaSecret;
      expect(trustedRows).toHaveLength(1);

      // Replacement: a current code starts it, a code from the pending secret completes it -- but
      // the trust clear the completion triggers rejects once.
      const now = Date.now() + 60_000;
      vi.useFakeTimers({ now });
      try {
        const replacement = await service.beginEnrolment('1');
        vi.setSystemTime(now + 60_000);

        fixture.trustedMocks.deleteMany.mockRejectedValueOnce(new Error('boom'));

        await expect(
          service.completeEnrolment(
            '1',
            generateTotp({ secret: base32Decode(replacement.secret), step: 30, digits: 6 })
          )
        ).rejects.toThrow('boom');
      } finally {
        vi.useRealTimers();
      }

      // The promotion rolled back with the failed clear: the account is still enrolled on the OLD
      // authenticator, and the trust the clear could not remove is still on file.
      expect(users.get('1')!.mfaSecret).toBe(previousSecret);
      expect(trustedRows).toHaveLength(1);
    });

    test('hashes the recovery codes before the promotion transaction opens', async () => {
      // bcrypt inside a transaction holds it open for every round; on SQLite that blocks all writes.
      const { strapi } = buildStrapi();
      const hashedInTransaction: boolean[] = [];
      const service = createMfaService({
        ...defaultDeps(strapi),
        auth: {
          validatePassword: async () => true,
          async hashPassword(v: string) {
            hashedInTransaction.push(strapi.db.inTransaction());
            return `h:${v}`;
          },
        },
      });

      const { secret } = await service.beginEnrolment('1');
      await service.completeEnrolment(
        '1',
        generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 })
      );

      expect(hashedInTransaction.length).toBeGreaterThan(0);
      expect(hashedInTransaction.every((inside) => !inside)).toBe(true);
    });

    test('a first enrolment discards trusts and challenges left from an earlier one', async () => {
      // The state a rollback and roll forward leaves: the `mfa*` columns are gone, so the user is
      // unenrolled, but the persisted tables still hold the old enrolment's rows.
      const fixture = buildStrapi();
      const { strapi, trustedRows, challenges } = fixture;
      const leftover = { userId: '1', createdAt: new Date() };
      trustedRows.push({
        ...leftover,
        id: 90,
        tokenHash: 'old',
        deviceId: null,
        deviceName: null,
        expiresAt: new Date(Date.now() + 86_400_000),
        lastUsedAt: null,
      });
      challenges.push({
        id: 92,
        token: 'old',
        userId: '1',
        attempts: 0,
        expiresAt: new Date(Date.now() + 60_000),
        consumedAt: null,
      } as never);
      const service = createMfaService(defaultDeps(strapi));

      const { secret } = await service.beginEnrolment('1');
      const result = await service.completeEnrolment(
        '1',
        generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 })
      );

      expect(result.replaced).toBe(false);
      expect(trustedRows).toHaveLength(0);
      expect(challenges).toHaveLength(0);
    });

    // A passkey is a factor of its own now: an account holding one is enrolled, so adding an
    // authenticator app is not a first enrolment. It costs a code (a recovery code, the only one
    // such an account can type) and leaves the passkey where it is.
    test('an authenticator app added beside a passkey keeps the passkey', async () => {
      const { strapi, passkeyRows, recoveryRows } = buildStrapi();
      passkeyRows.push({
        id: 91,
        userId: '1',
        createdAt: new Date(),
        credentialId: 'kept',
        publicKey: 'kept',
        counter: 0,
        transports: null,
        name: 'Key',
        lastUsedAt: null,
      });
      recoveryRows.push({ id: 1, userId: 1, codeHash: 'h:ABCDEFGHJK', usedAt: null });
      const service = createMfaService(defaultDeps(strapi));

      const { secret } = await service.beginEnrolment('1');
      const result = await service.completeEnrolment(
        '1',
        generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 })
      );

      expect(result.replaced).toBe(false);
      expect(passkeyRows.map((row) => row.credentialId)).toEqual(['kept']);
    });

    test('a replacement keeps the passkeys, which are credentials the user still holds', async () => {
      const { strapi, passkeyRows } = buildStrapi();
      const service = createMfaService(defaultDeps(strapi));

      const { secret } = await service.beginEnrolment('1');
      await service.completeEnrolment(
        '1',
        generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 })
      );
      passkeyRows.push({
        id: 91,
        userId: '1',
        createdAt: new Date(),
        credentialId: 'kept',
        publicKey: 'kept',
        counter: 0,
        transports: null,
        name: 'Key',
        lastUsedAt: null,
      });

      const now = Date.now() + 60_000;
      vi.useFakeTimers({ now });
      try {
        const replacement = await service.beginEnrolment('1');
        vi.setSystemTime(now + 60_000);
        await service.completeEnrolment(
          '1',
          generateTotp({ secret: base32Decode(replacement.secret), step: 30, digits: 6 })
        );
      } finally {
        vi.useRealTimers();
      }

      expect(passkeyRows.map((row) => row.credentialId)).toEqual(['kept']);
    });
  });
});

describe('mfa service: reconcileOrphanedRows', () => {
  /** Users 1 (enrolled) and 2 (no factor), plus rows for both and for a deleted user 3. */
  const setup = () => {
    const users = new Map<string, Record<string, unknown>>();
    const fixture = buildMfaFixture({
      userOverrides: { findMany: vi.fn(async () => [...users.values()].map((u) => ({ ...u }))) },
    });
    fixture.users.get('1')!.mfaSecret = 'enc:secret';
    fixture.users.get('1')!.mfaEnabledAt = new Date();
    fixture.users.set('2', {
      ...fixture.users.get('1')!,
      id: 2,
      mfaSecret: null,
      mfaEnabledAt: null,
    });
    for (const [key, value] of fixture.users) users.set(key, value);

    for (const userId of ['1', '2', '3']) {
      const createdAt = new Date();
      fixture.recoveryRows.push({ id: Number(userId), userId, codeHash: 'h', usedAt: null });
      fixture.trustedRows.push({
        id: Number(userId),
        userId,
        tokenHash: `t${userId}`,
        deviceId: null,
        deviceName: null,
        expiresAt: new Date(Date.now() + 86_400_000),
        lastUsedAt: null,
        createdAt,
      });
      // A passkey is a factor: user 2 has none, or it would count as enrolled
      if (userId !== '2')
        fixture.passkeyRows.push({
          id: Number(userId),
          userId,
          credentialId: `c${userId}`,
          publicKey: 'k',
          counter: 0,
          transports: null,
          name: 'Key',
          lastUsedAt: null,
          createdAt,
        });
      fixture.challenges.push({
        id: Number(userId),
        token: `x${userId}`,
        userId,
        attempts: 0,
        expiresAt: new Date(Date.now() + 60_000),
        consumedAt: null,
      } as never);
      fixture.events.push({
        id: Number(userId),
        userId,
        type: 'disabled',
        metadata: {},
        seenAt: null,
        createdAt,
      });
    }

    const service = createMfaService({
      strapi: fixture.strapi as unknown as Core.Strapi,
      encryption: { encrypt: (v: string) => `enc:${v}`, decrypt: (v: string) => v.slice(4) },
      auth: { validatePassword: async () => true, hashPassword: async (v: string) => `h:${v}` },
    });

    return { ...fixture, service };
  };

  test('keeps only credentials of enrolled users, and factors and events of existing ones', async () => {
    const { service, recoveryRows, trustedRows, passkeyRows, challenges, events } = setup();

    // Users 2 and 3: a recovery code, a trusted device and a challenge each; user 3: a passkey and
    // an event
    await expect(service.reconcileOrphanedRows()).resolves.toBe(8);

    expect(recoveryRows.map((r) => String(r.userId))).toEqual(['1']);
    expect(trustedRows.map((r) => String(r.userId))).toEqual(['1']);
    expect(passkeyRows.map((r) => String(r.userId))).toEqual(['1']);
    expect(challenges.map((r) => String(r.userId))).toEqual(['1']);
    // A notice is history, not a credential: an unenrolled user keeps theirs.
    expect(events.map((r) => String(r.userId))).toEqual(['1', '2']);
  });

  test('is a no-op on a consistent table', async () => {
    const { service } = setup();
    await service.reconcileOrphanedRows();

    await expect(service.reconcileOrphanedRows()).resolves.toBe(0);
  });
});

describe('mfa service: isEnabled', () => {
  test('is off when the future flag is off, even if config.enabled is true', () => {
    const { strapi } = buildStrapi({
      features: { future: { isEnabled: vi.fn(() => false) } },
    });
    const service = createMfaService(defaultDeps(strapi));

    expect(service.isEnabled()).toBe(false);
  });

  test('is off when the future flag is on but config.enabled is false', () => {
    const { strapi } = buildStrapi({
      config: {
        get: vi.fn((path: string, defaultValue?: unknown) =>
          path === 'admin.auth.mfa' ? { enabled: false } : defaultValue
        ),
      },
    });
    const service = createMfaService(defaultDeps(strapi));

    expect(service.isEnabled()).toBe(false);
  });

  test('is on only when the future flag is on and config.enabled is true', () => {
    const { strapi } = buildStrapi();
    const service = createMfaService(defaultDeps(strapi));

    expect(service.isEnabled()).toBe(true);
  });

  /**
   * Pins what the architecture page documents: the future flag is read on every call, while
   * `admin.auth.mfa` is read once and cached for the process. A test that builds a fresh service
   * and reads once cannot tell those apart; this one changes both between two calls.
   */
  test('re-reads the future flag on every call but reads the config once', () => {
    let flag = true;
    let enabled = true;
    const get = vi.fn((path: string, defaultValue?: unknown) =>
      path === 'admin.auth.mfa' ? { enabled } : defaultValue
    );
    const { strapi } = buildStrapi({
      features: { future: { isEnabled: vi.fn(() => flag) } },
      config: { get },
    });
    const service = createMfaService(defaultDeps(strapi));

    expect(service.isEnabled()).toBe(true);

    flag = false;
    expect(service.isEnabled()).toBe(false);

    flag = true;
    enabled = false;
    // Still on: the config was cached at the first read, so changing it needs a restart.
    expect(service.isEnabled()).toBe(true);
    expect(get.mock.calls.filter(([path]) => path === 'admin.auth.mfa')).toHaveLength(1);
  });
});

describe('mfa service: recovery codes', () => {
  // Deliberately not the MFA_DEFAULTS value (10): a fixture that matches the default can't
  // distinguish "read the config" from "ignore it and use the default".
  const DEFAULT_RECOVERY_CODE_COUNT = 7;

  /**
   * Adapter onto the merged fixture at the top of this file. `recoveryCodeCount` defaults
   * to a non-default value. Everything else — snapshot hand-outs, a live
   * conditional UPDATE — is the shared fixture's job, so the recovery suite and the challenge
   * suite cannot drift into two different notions of the same store.
   */
  const setup = (options: { recoveryCodeCount?: number } = {}) => {
    const fixture = buildMfaFixture({
      mfaConfig: {
        recoveryCodeCount: options.recoveryCodeCount ?? DEFAULT_RECOVERY_CODE_COUNT,
      },
    });

    return {
      strapi: fixture.strapi,
      rows: fixture.recoveryRows,
      createMany: fixture.recoveryMocks.createMany,
    };
  };

  const deps = (strapi: unknown) => ({
    strapi: strapi as never,
    encryption: { encrypt: (v: string) => v, decrypt: (v: string) => v },
    auth: {
      validatePassword: async (plain: string, hash: string) => hash === `h:${plain}`,
      hashPassword: async (plain: string) => `h:${plain}`,
    } as never,
  });

  test('issues the configured number of codes and stores only hashes', async () => {
    const { strapi, rows } = setup();
    const service = createMfaService(deps(strapi));

    const codes = await service.issueRecoveryCodes('1');

    expect(codes).toHaveLength(DEFAULT_RECOVERY_CODE_COUNT);
    expect(rows).toHaveLength(DEFAULT_RECOVERY_CODE_COUNT);
    // The plaintext must never be stored.
    for (const code of codes) {
      expect(rows.some((r) => r.codeHash === code)).toBe(false);
    }
  });

  test('a code works once and not twice', async () => {
    const { strapi } = setup();
    const service = createMfaService(deps(strapi));

    const [code] = await service.issueRecoveryCodes('1');

    expect(await service.consumeRecoveryCode('1', code)).toBe(true);
    expect(await service.consumeRecoveryCode('1', code)).toBe(false);
  });

  test('accepts a code the user typed with dashes and lowercase', async () => {
    const { strapi } = setup();
    const service = createMfaService(deps(strapi));

    const [code] = await service.issueRecoveryCodes('1');
    const messy = `${code.slice(0, 5).toLowerCase()}-${code.slice(5).toLowerCase()}`;

    expect(await service.consumeRecoveryCode('1', messy)).toBe(true);
  });

  test('rejects an unknown code', async () => {
    const { strapi } = setup();
    const service = createMfaService(deps(strapi));

    await service.issueRecoveryCodes('1');
    expect(await service.consumeRecoveryCode('1', 'ZZZZZZZZZZ')).toBe(false);
  });

  test('regenerating replaces the whole set', async () => {
    const { strapi, rows } = setup();
    const service = createMfaService(deps(strapi));

    const first = await service.issueRecoveryCodes('1');
    await service.issueRecoveryCodes('1');

    expect(rows).toHaveLength(DEFAULT_RECOVERY_CODE_COUNT);
    expect(await service.consumeRecoveryCode('1', first[0])).toBe(false);
  });

  test('reports how many unused codes remain, ignoring consumed ones', async () => {
    const { strapi } = setup();
    const service = createMfaService(deps(strapi));

    const codes = await service.issueRecoveryCodes('1');
    await service.consumeRecoveryCode('1', codes[0]);

    expect(await service.countUnusedRecoveryCodes('1')).toBe(DEFAULT_RECOVERY_CODE_COUNT - 1);
  });

  test('recoveryCodeCount: 0 deletes the old set and returns an empty array without calling createMany', async () => {
    const { strapi, rows, createMany } = setup({ recoveryCodeCount: 0 });
    const service = createMfaService(deps(strapi));

    // Seed an existing set the way a real deployment would have one before an operator turns
    // recovery codes off.
    await service.issueRecoveryCodes('1');
    createMany.mockClear();

    const codes = await service.issueRecoveryCodes('1');

    expect(codes).toEqual([]);
    expect(rows).toHaveLength(0);
    expect(createMany).not.toHaveBeenCalled();
  });

  test('the replay guard allows only one winner when two requests race for the same code', async () => {
    const { strapi, rows } = setup();
    const service = createMfaService(deps(strapi));

    const [code] = await service.issueRecoveryCodes('1');

    const [a, b] = await Promise.all([
      service.consumeRecoveryCode('1', code),
      service.consumeRecoveryCode('1', code),
    ]);

    // Exactly one of the two racing calls may win — a read-then-write implementation would let
    // both see the pre-write state (usedAt: null) and both return true.
    expect([a, b].sort()).toEqual([false, true]);
    expect(rows.find((r) => r.codeHash === `h:${code}`)?.usedAt).toBeInstanceOf(Date);
  });
});

describe('mfa service: challenge lifecycle', () => {
  /** 32 random bytes, hex-encoded. Anything shorter or non-hex is a weaker token. */
  const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

  const setup = (
    options: {
      attemptsColumn?: string;
      mfaConfig?: Record<string, unknown>;
      /** Simulates an ENCRYPTION_KEY rotation: the stored secret can no longer be decrypted. */
      unreadableSecret?: boolean;
    } = {}
  ) => {
    const fixture = buildMfaFixture({
      challengeAttemptsColumn: options.attemptsColumn,
      mfaConfig: options.mfaConfig,
    });

    // A challenge only ever exists for someone already enrolled, so the fixture user is seeded
    // that way directly rather than driven through beginEnrolment/completeEnrolment: those would
    // consume a TOTP step on the way in and quietly weaken every replay assertion below.
    const secret = generateTotpSecret();
    const user = fixture.users.get('1')!;
    user.mfaSecret = `enc:${base32Encode(secret)}`;
    user.mfaEnabledAt = new Date();

    // Spies, not bare lambdas, so a test can assert which factor was even *attempted*. `decrypt`
    // is only ever reached through `readSecret` inside `verifyTotpForUser`, and
    // `validatePassword` only through `consumeRecoveryCode`'s candidate loop, so a zero call
    // count on either is proof that branch never ran.
    const decrypt = vi.fn((v: string) => (options.unreadableSecret ? null : v.slice(4)));
    const validatePassword = vi.fn(async (plain: string, hash: string) => hash === `h:${plain}`);

    const service = createMfaService({
      strapi: fixture.strapi as unknown as Core.Strapi,
      encryption: { encrypt: (v: string) => `enc:${v}`, decrypt },
      auth: { validatePassword, hashPassword: async (plain: string) => `h:${plain}` },
    });

    return {
      ...fixture,
      service,
      secret,
      decrypt,
      validatePassword,
      validCode: () => generateTotp({ secret }),
    };
  };

  type ChallengeService = ReturnType<typeof setup>['service'];

  /**
   * Spends the entire account-scoped budget the way an attacker with a valid password would:
   * a fresh challenge every time the per-challenge cap is reached. Without the account tier this
   * loop would never need to stop.
   */
  const burnAccountBudget = async (service: ChallengeService) => {
    const perChallenge = MFA_DEFAULTS.maxChallengeAttempts;
    const perAccount = MFA_DEFAULTS.maxUserAttempts;
    let spent = 0;

    while (spent < perAccount) {
      const { token } = await service.createChallenge('1');
      for (let i = 0; i < perChallenge && spent < perAccount; i += 1) {
        const outcome = await service.verifyChallenge(token, '000000');
        expect(outcome).toEqual({ ok: false, reason: 'invalid' });
        spent += 1;
      }
    }

    return spent;
  };

  /** Moves the start of every account's attempt window `seconds` into the past, standing in for
   * the passage of time. */
  const ageAttemptWindow = (stateRows: Array<Record<string, unknown>>, seconds: number) => {
    for (const row of stateRows) {
      row.failedAttemptsWindowStartedAt = new Date(Date.now() - seconds * 1000);
    }
  };

  /**
   * The window is fixed: it starts at the first attempt after the previous one expired and the
   * count restarts when it ends. Failures late in one window do not carry into the next.
   */
  test('the attempt window is fixed, not rolling', async () => {
    const { service, stateRows } = setup();
    const window = MFA_DEFAULTS.userAttemptWindow;
    const max = MFA_DEFAULTS.maxUserAttempts;

    // One short of the cap, in a window about to end
    setAttemptWindow(stateRows, '1', max - 1, window - 1);
    const { token } = await service.createChallenge('1');
    await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(failedAttemptsOf(stateRows, '1')).toBe(max);
    expect(await service.isAccountThrottled('1')).toBe(true);

    // Once it ends, the next attempt opens a new window that counts from zero
    ageAttemptWindow(stateRows, window + 1);
    const { token: next } = await service.createChallenge('1');
    await expect(service.verifyChallenge(next, '000000')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(failedAttemptsOf(stateRows, '1')).toBe(1);
    const startedAt = new Date(
      stateRows[0].failedAttemptsWindowStartedAt as string | Date
    ).getTime();
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });

  test('a refund after the window restarted leaves the count of the new window alone', async () => {
    const { service, stateRows } = setup();
    const window = MFA_DEFAULTS.userAttemptWindow;
    const start = Date.now();

    // Reserved in window A, still in flight when A ends
    vi.useFakeTimers({ now: start, toFake: ['Date'] });
    const inA = (await service.reserveAttempt('1'))!;
    vi.setSystemTime(start + (window + 1) * 1000);

    // Window B opens with its own reservation
    const inB = (await service.reserveAttempt('1'))!;
    expect(failedAttemptsOf(stateRows, '1')).toBe(1);

    // A's refund belongs to A: lowering B would let a burst past the cap
    await inA.settle();
    expect(failedAttemptsOf(stateRows, '1')).toBe(1);

    // B's own refund still applies
    await inB.settle();
    expect(failedAttemptsOf(stateRows, '1')).toBe(0);
    vi.useRealTimers();
  });

  test('the first attempt creates the state row when the account has none', async () => {
    const { service, stateRows } = setup();
    expect(stateRows).toHaveLength(0);
    expect(await service.isAccountThrottled('1')).toBe(false);

    const attempt = await service.reserveAttempt('1');
    expect(attempt).not.toBeNull();
    expect(failedAttemptsOf(stateRows, '1')).toBe(1);
    await attempt!.settle();
    expect(failedAttemptsOf(stateRows, '1')).toBe(0);
  });

  test('concurrent wrong codes cannot spend more than the account budget', async () => {
    // Count-then-verify let every request in a burst read the same count. The attempt is now
    // recorded before the count, so the burst is bounded by the budget, not by its own size.
    const { service, events, stateRows } = setup();
    const burst = MFA_DEFAULTS.maxUserAttempts * 3;
    const tokens = await Promise.all(
      Array.from({ length: Math.ceil(burst / MFA_DEFAULTS.maxChallengeAttempts) }, () =>
        service.createChallenge('1')
      )
    );

    const outcomes = await Promise.all(
      Array.from({ length: burst }, (_, i) =>
        service.verifyChallenge(tokens[i % tokens.length].token, '000000')
      )
    );

    const verified = outcomes.filter((outcome) => !outcome.ok && outcome.reason === 'invalid');
    expect(verified.length).toBeLessThanOrEqual(MFA_DEFAULTS.maxUserAttempts);
    expect(events.filter((e) => e.type === 'challenge_failed').length).toBeLessThanOrEqual(
      MFA_DEFAULTS.maxUserAttempts
    );
    // The counter never ran past the cap: every reservation past it matched no row
    expect(failedAttemptsOf(stateRows, '1')).toBeLessThanOrEqual(MFA_DEFAULTS.maxUserAttempts);
  });

  test('a reset staged on a challenge comes back from the factor that consumes it', async () => {
    const { service, validCode } = setup();

    const { token } = await service.createChallenge('1', { pendingPasswordHash: '$2a$staged' });

    await expect(service.verifyChallenge(token, validCode())).resolves.toEqual({
      ok: true,
      userId: '1',
      pendingPasswordHash: '$2a$staged',
    });
  });

  test('a correct code leaves no attempt behind and writes no event row', async () => {
    const { service, events, stateRows, validCode } = setup();

    const { token } = await service.createChallenge('1');
    await expect(service.verifyChallenge(token, validCode())).resolves.toEqual({
      ok: true,
      userId: '1',
    });

    // The reservation was given back, and a successful login is not a visible event
    expect(failedAttemptsOf(stateRows, '1')).toBe(0);
    expect(events).toHaveLength(0);
  });

  test('a wrong code keeps its attempt and writes one challenge_failed notice row', async () => {
    const { service, events, stateRows, validCode } = setup();

    const { token } = await service.createChallenge('1');
    await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(failedAttemptsOf(stateRows, '1')).toBe(1);
    expect(events.map((e) => e.type)).toEqual(['challenge_failed']);

    // The success after it gives back only its own reservation, not the earlier failure
    await expect(service.verifyChallenge(token, validCode())).resolves.toEqual({
      ok: true,
      userId: '1',
    });
    expect(failedAttemptsOf(stateRows, '1')).toBe(1);
    expect(events.map((e) => e.type)).toEqual(['challenge_failed']);
  });

  test('giving an attempt back never takes the counter below zero', async () => {
    const { service, stateRows } = setup();

    const attempt = (await service.reserveAttempt('1'))!;
    expect(failedAttemptsOf(stateRows, '1')).toBe(1);
    // The window restarted while the reservation was in flight: the row is already at zero
    setAttemptWindow(stateRows, '1', 0);
    await attempt.settle();

    expect(failedAttemptsOf(stateRows, '1')).toBe(0);
  });

  test('a fresh challenge grants nothing until a code is presented', async () => {
    const { service, challenges } = setup();

    const { token, expiresIn } = await service.createChallenge('1');

    // The token is unguessable and carries the full 32 bytes: it is the only thing standing
    // between a password holder and a session, so a short or non-random token is a real finding.
    expect(token).toMatch(TOKEN_PATTERN);
    expect(expiresIn).toBe(MFA_DEFAULTS.challengeTtl);

    // Stored as its hash, like every other bearer token in admin
    expect(challenges.some((c) => c.token === token)).toBe(false);
    const row = challenges.find((c) => c.token === hashTrustToken(token))!;
    expect(row).toBeDefined();
    // Unconsumed and unattempted: creating a challenge must not be, or imply, a passed factor.
    expect(row.consumedAt).toBeNull();
    expect(row.attempts).toBe(0);
    expect(row.userId).toBe(1);
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + MFA_DEFAULTS.challengeTtl * 1000
    );

    // Holding the token buys nothing on its own. Presenting it with no code is a failed attempt,
    // not a pass and not a free retry — an implementation that short-circuited an empty code
    // before the counter (or, worse, treated "no code" as "nothing to reject") would fail here.
    await expect(service.verifyChallenge(token, '')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(challenges.find((c) => c.token === hashTrustToken(token))!.attempts).toBe(1);
  });

  test('an expired challenge is unusable', async () => {
    const { service, challenges, users, events, validCode } = setup();

    const { token } = await service.createChallenge('1');
    challenges.find((c) => c.token === hashTrustToken(token))!.expiresAt = new Date(
      Date.now() - 1000
    );

    // Rejected on read, so expiry does not depend on the sweep having run. A correct code cannot
    // revive it either — expiry is checked before anything is judged.
    await expect(service.verifyChallenge(token, validCode())).resolves.toEqual({
      ok: false,
      reason: 'unusable',
    });

    // Nothing was spent on a challenge that was never going to be usable: no attempt charged, no
    // TOTP step burned (so the code still works on a fresh challenge), no failure recorded
    // against the account. Checking the code first would have consumed the step and handed an
    // attacker a way to burn a legitimate user's codes through dead challenges.
    expect(challenges.find((c) => c.token === hashTrustToken(token))!.attempts).toBe(0);
    expect(users.get('1')!.mfaLastUsedStep).toBeNull();
    expect(events).toHaveLength(0);

    // An unparseable expiry fails closed too. `new Date('nonsense') <= new Date()` is false, so a
    // naive comparison would read a malformed `expiresAt` as "never expires" — a challenge that
    // outlives its window forever is the same finding as no window at all.
    challenges.find((c) => c.token === hashTrustToken(token))!.expiresAt = new Date('nonsense');
    await expect(service.verifyChallenge(token, validCode())).resolves.toEqual({
      ok: false,
      reason: 'unusable',
    });
    expect(challenges.find((c) => c.token === hashTrustToken(token))!.attempts).toBe(0);
  });

  test('a consumed challenge cannot be reused', async () => {
    const { service, challenges, validCode } = setup();

    const { token } = await service.createChallenge('1');
    await expect(service.verifyChallenge(token, validCode())).resolves.toEqual({
      ok: true,
      userId: '1',
    });

    // Success destroys the row, so the token cannot be presented again at all.
    expect(challenges.some((c) => c.token === hashTrustToken(token))).toBe(false);
    await expect(service.verifyChallenge(token, validCode())).resolves.toEqual({
      ok: false,
      reason: 'unusable',
    });
  });

  test('a challenge is single-use even when two valid factors are presented at once', async () => {
    const { service, challenges, validCode } = setup();
    const [recoveryCode] = await service.issueRecoveryCodes('1');

    const { token } = await service.createChallenge('1');

    // Two genuinely valid factors racing on one token. Both would pass their own verification, so
    // only the challenge's own single-use consume can stop the token authorising two operations.
    // A delete that ignores its affected-row count lets both through.
    const outcomes = await Promise.all([
      service.verifyChallenge(token, validCode()),
      service.verifyChallenge(token, recoveryCode),
    ]);

    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(challenges.some((c) => c.token === hashTrustToken(token))).toBe(false);
  });

  test('a challenge whose attempt cap is exhausted is refused for good', async () => {
    const { service, challenges, validCode } = setup();
    const cap = MFA_DEFAULTS.maxChallengeAttempts;

    const { token } = await service.createChallenge('1');

    for (let i = 0; i < cap; i += 1) {
      await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
        ok: false,
        reason: 'invalid',
      });
    }

    // Exactly `cap` guesses were evaluated, no more and no fewer: an off-by-one here is a free
    // extra guess per challenge, forever.
    expect(challenges.find((c) => c.token === hashTrustToken(token))!.attempts).toBe(cap);

    await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
      ok: false,
      reason: 'exhausted',
    });
    // Left for the expiry sweep, not deleted by the refused request: a concurrent request that
    // won the last attempt may still be finishing with it. Nothing resets the counter.
    expect(challenges.find((c) => c.token === hashTrustToken(token))!.attempts).toBe(cap);

    // And a correct code cannot rescue an exhausted challenge — the user must start again from
    // their password, which is the point of the per-challenge tier.
    await expect(service.verifyChallenge(token, validCode())).resolves.toEqual({
      ok: false,
      reason: 'exhausted',
    });
    expect(challenges.find((c) => c.token === hashTrustToken(token))!.attempts).toBe(cap);

    // The sweep removes it once expired
    challenges.find((c) => c.token === hashTrustToken(token))!.expiresAt = new Date(0);
    await service.sweepExpiredChallenges();
    expect(challenges.some((c) => c.token === hashTrustToken(token))).toBe(false);
  });

  test('the request that wins the last attempt keeps its recovery code while a parallel one is refused', async () => {
    const { service, challenges, recoveryRows, validatePassword } = setup();
    const cap = MFA_DEFAULTS.maxChallengeAttempts;
    const [recoveryCode] = await service.issueRecoveryCodes('1');
    const { token } = await service.createChallenge('1');
    const row = challenges.find((c) => c.token === hashTrustToken(token))!;
    // Every attempt but one is already spent
    row.attempts = cap - 1;

    // The winner takes the last attempt and is held inside its recovery-code check, after the
    // increment and before its consume, until the loser has been refused
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reachedCheck!: () => void;
    const atCheck = new Promise<void>((resolve) => {
      reachedCheck = resolve;
    });
    const original = validatePassword.getMockImplementation()!;
    validatePassword.mockImplementation(async (plain: string, hash: string) => {
      reachedCheck();
      await held;
      return original(plain, hash);
    });

    const winner = service.verifyChallenge(token, recoveryCode);
    await atCheck;
    expect(row.attempts).toBe(cap);

    // The loser finds the cap reached and is refused, without touching the row
    const loser = await service.verifyChallenge(token, '000000');
    expect(loser).toEqual({ ok: false, reason: 'exhausted' });
    expect(challenges.some((c) => c.token === hashTrustToken(token))).toBe(true);

    release();
    await expect(winner).resolves.toEqual({ ok: true, userId: '1' });
    // The winner's consume removed the row, and its recovery code is spent exactly once
    expect(challenges.some((c) => c.token === hashTrustToken(token))).toBe(false);
    expect(recoveryRows.filter((r) => r.usedAt !== null)).toHaveLength(1);
    // And the exhausted, consumed challenge signs nobody else in
    await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
      ok: false,
      reason: 'unusable',
    });
  });

  test('concurrent presentations cannot exceed the per-challenge cap', async () => {
    const { service, challenges } = setup();
    const cap = MFA_DEFAULTS.maxChallengeAttempts;

    const { token } = await service.createChallenge('1');

    const outcomes = await Promise.all(
      Array.from({ length: cap + 3 }, () => service.verifyChallenge(token, '000000'))
    );

    expect(outcomes.every((outcome) => outcome.ok === false)).toBe(true);

    // At most `cap` of them were actually evaluated as attempts; the rest were refused without
    // being judged. A read-then-write increment lets all cap+3 read the same pre-write counter,
    // pass the cap check and be evaluated — that is precisely the bug this test exists to catch,
    // and it is how a "5 attempts" cap becomes "as many as you can send at once".
    const evaluated = outcomes.filter((outcome) => !outcome.ok && outcome.reason === 'invalid');
    const refused = outcomes.filter(
      (outcome) => !outcome.ok && (outcome.reason === 'exhausted' || outcome.reason === 'unusable')
    );

    expect(evaluated.length).toBeLessThanOrEqual(cap);
    expect(evaluated.length + refused.length).toBe(cap + 3);

    // The counter itself never ran past the cap either (the row is normally gone by now).
    const row = challenges.find((c) => c.token === hashTrustToken(token));
    expect(row === undefined || Number(row.attempts) <= cap).toBe(true);
  });

  test('challenge recycling is capped account-wide', async () => {
    const { service, challenges, users, events, validCode } = setup();

    // An attacker who already holds an unspent challenge, created before the account filled up.
    const { token: held } = await service.createChallenge('1');

    const spent = await burnAccountBudget(service);
    expect(spent).toBe(MFA_DEFAULTS.maxUserAttempts);
    expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(
      MFA_DEFAULTS.maxUserAttempts
    );
    expect(await service.isAccountThrottled('1')).toBe(true);

    // No new challenge: without this, the per-challenge cap is only a speed bump, since a fresh
    // challenge resets the counter and the loop above could run forever.
    await expect(service.createChallenge('1')).rejects.toBeInstanceOf(errors.RateLimitError);

    // And the already-held challenge is refused too. Throttling only createChallenge would let
    // anyone who grabbed a challenge first keep guessing straight through the account cap.
    const attemptsBefore = challenges.find((c) => c.token === hashTrustToken(held))!.attempts;
    await expect(service.verifyChallenge(held, validCode())).resolves.toEqual({
      ok: false,
      reason: 'throttled',
    });

    // Refused before anything was spent: a throttled request must not cost an attempt, and must
    // not consume the legitimate user's TOTP step — otherwise the throttle becomes a way to burn
    // the codes of the account it is supposed to protect.
    expect(challenges.find((c) => c.token === hashTrustToken(held))!.attempts).toBe(attemptsBefore);
    expect(users.get('1')!.mfaLastUsedStep).toBeNull();
  });

  test('the account cap clears once its window passes', async () => {
    const { service, stateRows, validCode } = setup();
    const window = MFA_DEFAULTS.userAttemptWindow;

    await burnAccountBudget(service);
    expect(await service.isAccountThrottled('1')).toBe(true);

    // Still inside the window: the throttle holds. This is the assertion that catches a window
    // applied in the wrong unit — treating userAttemptWindow as milliseconds would drop
    // 14-minute-old failures out of a 15-minute window immediately.
    ageAttemptWindow(stateRows, window - 60);
    expect(await service.isAccountThrottled('1')).toBe(true);

    // Past the window it self-clears, never a permanent lockout: a locked-out admin with no way
    // back in is an outage, not a security control.
    ageAttemptWindow(stateRows, window + 60);
    expect(await service.isAccountThrottled('1')).toBe(false);

    const { token } = await service.createChallenge('1');
    expect(token).toMatch(TOKEN_PATTERN);
    await expect(service.verifyChallenge(token, validCode())).resolves.toEqual({
      ok: true,
      userId: '1',
    });
  });

  test('a recovery code satisfies a challenge and records the event', async () => {
    const { service, challenges, events, recoveryRows } = setup();
    const codes = await service.issueRecoveryCodes('1');

    const { token } = await service.createChallenge('1');
    await expect(service.verifyChallenge(token, codes[0])).resolves.toEqual({
      ok: true,
      userId: '1',
    });

    expect(recoveryRows.find((r) => r.codeHash === `h:${codes[0]}`)!.usedAt).toBeInstanceOf(Date);
    expect(challenges.some((c) => c.token === hashTrustToken(token))).toBe(false);

    const recorded = events.filter((e) => e.type === 'recovery_code_used');
    expect(recorded).toHaveLength(1);
    expect(recorded[0].userId).toBe(1);
    // The event is a notice, not an audit of the secret material. A recorded code is a stored
    // credential in a table nobody thinks of as credential storage.
    const serialised = JSON.stringify(recorded[0]);
    for (const code of codes) {
      expect(serialised).not.toContain(code);
    }
    expect(serialised).not.toMatch(/otpauth|secret/i);

    // The spent code cannot satisfy a second challenge, but an unused one still can.
    const { token: second } = await service.createChallenge('1');
    await expect(service.verifyChallenge(second, codes[0])).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });
    await expect(service.verifyChallenge(second, codes[1])).resolves.toEqual({
      ok: true,
      userId: '1',
    });
  });

  test('a totp code already consumed in another challenge is rejected as a replay', async () => {
    const { service, users, challenges, events, validCode } = setup();
    const code = validCode();

    const { token: first } = await service.createChallenge('1');
    await expect(service.verifyChallenge(first, code)).resolves.toEqual({ ok: true, userId: '1' });

    const consumedStep = Number(users.get('1')!.mfaLastUsedStep);
    expect(consumedStep).toBeGreaterThan(0);

    // RFC 6238 section 5.2: a brand new challenge must not resurrect a code already spent. The
    // step is consumed per account, not per challenge, so B cannot accept it even though B has
    // its own untouched attempt counter — an implementation that scoped the replay guard to the
    // challenge would hand an observer of one code a free second login for the rest of the step.
    const { token: second } = await service.createChallenge('1');
    await expect(service.verifyChallenge(second, code)).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });

    // The replayed presentation was charged as a failure at both tiers, and the recorded step is
    // unchanged (nothing rewound it to let the code work again).
    expect(Number(users.get('1')!.mfaLastUsedStep)).toBe(consumedStep);
    expect(challenges.find((c) => c.token === hashTrustToken(second))!.attempts).toBe(1);
    expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(1);
  });

  test('resolves the attempts column for the increment from strapi.db.metadata rather than hardcoding it', async () => {
    const { service, challenges, metadataGet } = setup({
      attemptsColumn: 'weird_attempts_col',
    });

    const { token } = await service.createChallenge('1');
    await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });

    expect(metadataGet).toHaveBeenCalledWith(CHALLENGE_UID);
    expect(challenges.find((c) => c.token === hashTrustToken(token))!.attempts).toBe(1);
  });

  test('a recovery code still works when the stored totp secret cannot be read', async () => {
    // The ENCRYPTION_KEY-rotation case recovery codes exist for. `verifyTotpForUser` throws for an
    // undecryptable secret, and that error's own message tells the user to present a recovery
    // code — so if the throw escaped `verifyChallenge`, the documented escape hatch would be
    // unreachable at the only endpoint that accepts it.
    const { service, challenges, events, recoveryRows, decrypt } = setup({
      unreadableSecret: true,
    });
    const codes = await service.issueRecoveryCodes('1');

    const { token } = await service.createChallenge('1');
    await expect(service.verifyChallenge(token, codes[0])).resolves.toEqual({
      ok: true,
      userId: '1',
    });

    expect(recoveryRows.find((r) => r.codeHash === `h:${codes[0]}`)!.usedAt).toBeInstanceOf(Date);
    expect(challenges.some((c) => c.token === hashTrustToken(token))).toBe(false);
    expect(events.filter((e) => e.type === 'recovery_code_used')).toHaveLength(1);

    // With the length routing a recovery-shaped code never reaches the TOTP branch at all, so the
    // broken secret is not merely survived, it is never touched.
    expect(decrypt).not.toHaveBeenCalled();
  });

  test('an unreadable totp secret fails the attempt instead of throwing, and still charges both tiers', async () => {
    const { service, strapi, challenges, events, secret } = setup({ unreadableSecret: true });

    const { token } = await service.createChallenge('1');

    // A totp-shaped code does reach the TOTP branch, where the secret read throws. That must be
    // "this code did not match", not an error escaping to the caller: propagating would skip the
    // `challenge_failed` event below, so the per-challenge counter would advance while the
    // account-scoped one never did — leaving an account with a broken secret guessable forever.
    await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });

    expect(challenges.find((c) => c.token === hashTrustToken(token))!.attempts).toBe(1);
    expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(1);
    // The operator's log names the account, or a fleet-wide key rotation is one line per login with
    // nothing to tell which user still needs recovering.
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('admin user 1 '));

    // Not swallowed silently: an operator needs to know why TOTP stopped working. And the warning
    // must not carry the thing it is about.
    const warn = strapi.log.warn as Mock;
    expect(warn).toHaveBeenCalled();
    const logged = warn.mock.calls.map((call) => String(call[0])).join(' ');
    expect(logged).toMatch(/recovery code/i);
    expect(logged).not.toContain(base32Encode(secret));
  });

  test('a totp-shaped wrong code costs no bcrypt comparisons', async () => {
    const { service, validatePassword } = setup();
    await service.issueRecoveryCodes('1');
    validatePassword.mockClear();

    const { token } = await service.createChallenge('1');
    await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });

    // There are ten unused codes sitting in the store, so without dispatching on the code's own
    // length this wrong 6-digit code would bcrypt-compare against every one of them — about a
    // second of CPU, on an unauthenticated endpoint, for every wrong guess.
    expect(validatePassword).not.toHaveBeenCalled();
  });

  test('a recovery-shaped wrong code costs no totp verification', async () => {
    const { service, decrypt, validatePassword } = setup();
    await service.issueRecoveryCodes('1');
    validatePassword.mockClear();

    const { token } = await service.createChallenge('1');
    await expect(service.verifyChallenge(token, 'ZZZZZZZZZZ')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });

    // The two factors have disjoint lengths, so a 10-character code is never a TOTP candidate and
    // the secret is never decrypted for it.
    expect(decrypt).not.toHaveBeenCalled();
    // ...but the recovery branch really did run, so the assertion above is about routing rather
    // than about nothing having happened.
    expect(validatePassword).toHaveBeenCalled();
  });

  // The shape dispatch normalises the submitted code (via `normaliseRecoveryCode`) only to decide
  // *which* branch to take, so the TOTP branch must be handed a normalised code too. `verifyTotp`
  // only `.trim()`s, never stripping internal whitespace: hand it the raw `code` and a
  // display-formatted "123 456" (some authenticator apps group digits) dispatches correctly -- 6
  // digits once spaces are stripped -- then fails `verifyTotp`'s own digit check, because
  // "123 456" is 7 characters. That rejects a genuinely valid code.
  test('a totp code typed with a display-format space still verifies', async () => {
    const { service, validCode } = setup();
    const code = validCode();
    const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;

    const { token } = await service.createChallenge('1');

    await expect(service.verifyChallenge(token, spaced)).resolves.toEqual({
      ok: true,
      userId: '1',
    });
  });

  test('sweeping removes expired challenges and leaves live ones alone', async () => {
    const { service, challenges } = setup();

    const { token: live } = await service.createChallenge('1');
    const { token: dead } = await service.createChallenge('1');
    challenges.find((c) => c.token === hashTrustToken(dead))!.expiresAt = new Date(
      Date.now() - 1000
    );

    await expect(service.sweepExpiredChallenges()).resolves.toBe(1);
    expect(challenges.map((c) => c.token)).toEqual([hashTrustToken(live)]);

    // Housekeeping only: nothing to do a second time, and it never touches a usable challenge.
    await expect(service.sweepExpiredChallenges()).resolves.toBe(0);
    expect(challenges.map((c) => c.token)).toEqual([hashTrustToken(live)]);
  });
});

describe('mfa service: events from the current login', () => {
  /**
   * `recordEvent` reads the session from the request context, as `strapi.requestContext` gives it,
   * and resolves its login family with the session manager's `findSession`. `login` adds a family;
   * `rotate` gives it a new session id the way a refresh does, carrying the family over.
   */
  const setup = () => {
    const fixture = buildMfaFixture();
    const request: { state: Record<string, unknown> } = { state: {} };
    const sessions = new Map<string, Record<string, unknown>>();
    const live = new Set<string>();
    (fixture.strapi as any).requestContext = { get: () => request };
    (fixture.strapi as any).sessionManager = Object.assign(
      () => ({
        listSessions: vi.fn(async () => [...live].map((id) => ({ ...sessions.get(id) }))),
        // What the session manager's `findSession` gives: any status, the family resolved
        findSession: vi.fn(async (sessionId: string) => {
          const row = sessions.get(sessionId);
          return row ? { ...row } : null;
        }),
      }),
      { hasOrigin: () => true }
    );
    const service = createMfaService(defaultDeps(fixture.strapi));

    const login = (sessionId: string, familyId: string, loginAt: Date) => {
      sessions.set(sessionId, {
        sessionId,
        origin: 'admin',
        userId: '1',
        createdAt: loginAt,
        familyId,
        metadata: { loginAt: loginAt.toISOString() },
      });
      live.add(sessionId);
    };
    const rotate = (from: string, to: string) => {
      sessions.set(to, { ...sessions.get(from)!, sessionId: to, createdAt: new Date() });
      live.delete(from);
      live.add(to);
    };
    const act = async (sessionId: string | undefined, run: () => Promise<unknown>) => {
      request.state = sessionId ? { session: { id: sessionId } } : {};
      await run();
    };

    return { ...fixture, service, request, login, rotate, act, live };
  };

  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

  test('recordEvent tags the event with the login family, not the session id', async () => {
    const { service, events, login, act } = setup();
    login('session-a', 'family-a', minutesAgo(5));

    await act('session-a', () => service.recordEvent('1', 'disabled'));

    expect(events[0].familyId).toBe('family-a');
  });

  test('an event recorded outside any request or session is left untagged', async () => {
    const { service, events } = setup();

    await service.recordEvent('1', 'locked');

    expect(events[0].familyId ?? null).toBeNull();
  });

  test('a login still recognises its own events after a refresh rotated its session id', async () => {
    // Keyed on the session id, the first refresh made a login's own actions look foreign to it.
    const { service, login, rotate, act } = setup();
    login('session-a', 'family-a', minutesAgo(5));
    await act('session-a', () => service.recordEvent('1', 'disabled'));
    rotate('session-a', 'session-a2');

    const notices = await service.unseenEvents('1', 'session-a2');

    expect(notices).toEqual([]);
  });

  test("unseenEvents leaves out the caller's own login, and keeps every other and untagged event", async () => {
    const { service, login, act } = setup();
    login('session-a', 'family-a', minutesAgo(10));
    login('session-b', 'family-b', minutesAgo(5));
    await act('session-a', () => service.recordEvent('1', 'disabled'));
    await act('session-b', () => service.recordEvent('1', 'enabled'));
    await act(undefined, () => service.recordEvent('1', 'unlocked', { byUserId: '9' }));

    const notices = await service.unseenEvents('1', 'session-a');

    expect(notices.map((n) => n.type).sort()).toEqual(['enabled', 'unlocked']);
    expect(notices[0]).not.toHaveProperty('familyId');
  });

  test('markEventsSeen with no ids leaves its own login’s events for the other logins', async () => {
    const { service, events, login, act } = setup();
    login('session-a', 'family-a', minutesAgo(10));
    login('session-b', 'family-b', minutesAgo(5));
    await act('session-a', () => service.recordEvent('1', 'disabled'));
    await act('session-b', () => service.recordEvent('1', 'enabled'));

    await service.markEventsSeen('1', undefined, 'session-a');

    expect(events.find((e) => e.type === 'disabled')!.seenAt).toBeNull();
    expect(events.find((e) => e.type === 'enabled')!.seenAt).not.toBeNull();
  });

  test('a newer login cannot clear notices from before it began while an older login is live', async () => {
    // The attacker case: they sign in beside the holder and try to dismiss the evidence (failed
    // codes from their own attempts, recorded before their session existed) before the holder sees it.
    const { service, events, login, act } = setup();
    login('victim', 'family-victim', minutesAgo(60));
    await act(undefined, () => service.recordEvent('1', 'challenge_failed'));
    events[0].createdAt = minutesAgo(2);
    login('attacker', 'family-attacker', minutesAgo(1));
    await act(undefined, () => service.recordEvent('1', 'unlocked', { byUserId: '9' }));

    await service.markEventsSeen('1', undefined, 'attacker');

    expect(events.find((e) => e.type === 'challenge_failed')!.seenAt).toBeNull();
    // What happened after it began, it may clear.
    expect(events.find((e) => e.type === 'unlocked')!.seenAt).not.toBeNull();
    // The older login still sees, and can clear, the earlier notice.
    expect((await service.unseenEvents('1', 'victim')).map((n) => n.type)).toEqual([
      'challenge_failed',
    ]);
    await service.markEventsSeen('1', undefined, 'victim');
    expect(events.find((e) => e.type === 'challenge_failed')!.seenAt).not.toBeNull();
  });

  test('the only live login can clear notices from before it began', async () => {
    // Otherwise a notice recorded while nobody was signed in (a lock, a reset) could never go.
    const { service, events, login, act } = setup();
    await act(undefined, () => service.recordEvent('1', 'reset', { byUserId: '9' }));
    events[0].createdAt = minutesAgo(30);
    login('session-a', 'family-a', minutesAgo(1));

    await service.markEventsSeen('1', undefined, 'session-a');

    expect(events[0].seenAt).not.toBeNull();
  });

  test('claimRequestEvents hands the events a login recorded to the family that login issues', async () => {
    const { service, events, request } = setup();
    // A recovery-code login: no session yet while the events are written.
    await service.recordEvent('1', 'recovery_code_used');
    await service.recordEvent('1', 'device_trusted', { days: 30 });

    await service.claimRequestEvents('family-new');

    expect(events.map((e) => e.familyId)).toEqual(['family-new', 'family-new']);
    // A later request with its own context starts clean.
    const other: { state: Record<string, unknown> } = { state: {} };
    (request as any).state = other.state;
    await service.claimRequestEvents('family-other');
    expect(events.map((e) => e.familyId)).toEqual(['family-new', 'family-new']);
  });

  test('claimRequestEvents queries nothing with the future flag off', async () => {
    // Every admin login reaches it; with the flag off no two-factor model may be touched
    const { service, strapi } = setup();
    const query = vi.fn(() => {
      throw new Error('no two-factor query with the flag off');
    });
    (strapi as any).db.query = query;
    (strapi.features.future.isEnabled as Mock).mockReturnValue(false);

    await expect(service.claimRequestEvents('family-new')).resolves.toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('mfa service: recentEvents (the profile history)', () => {
  /** Same request/session wiring as "events from the current login", trimmed to what this needs. */
  const setup = () => {
    const fixture = buildMfaFixture();
    const request: { state: Record<string, unknown> } = { state: {} };
    const sessions = new Map<string, Record<string, unknown>>();
    (fixture.strapi as any).requestContext = { get: () => request };
    const live = new Set<string>();
    (fixture.strapi as any).sessionManager = Object.assign(
      () => ({
        listSessions: vi.fn(async () => [...live].map((id) => ({ ...sessions.get(id) }))),
        // What the session manager's `findSession` gives: any status, the family resolved
        findSession: vi.fn(async (sessionId: string) => {
          const row = sessions.get(sessionId);
          return row ? { ...row } : null;
        }),
      }),
      { hasOrigin: () => true }
    );
    const service = createMfaService(defaultDeps(fixture.strapi));
    const login = (sessionId: string, familyId: string, loginAt = new Date()) => {
      sessions.set(sessionId, {
        sessionId,
        origin: 'admin',
        userId: '1',
        createdAt: loginAt,
        familyId,
        metadata: { loginAt: loginAt.toISOString() },
      });
      live.add(sessionId);
    };
    const act = async (sessionId: string | undefined, run: () => Promise<unknown>) => {
      request.state = sessionId ? { session: { id: sessionId } } : {};
      await run();
    };
    return { ...fixture, service, login, act };
  };

  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

  test("lists the caller's own recovery-code login and passkey, which the notices feed leaves out", async () => {
    // Round-3 bug: after a recovery-code login, and after adding a passkey, the profile's "Recent
    // security events" showed neither, because it read `unseenEvents`, which hides what the
    // caller's own login did.
    const { service, login, act } = setup();
    await act(undefined, () => service.recordEvent('1', 'recovery_code_used'));
    await service.claimRequestEvents('family-a');
    login('session-a', 'family-a');
    await act('session-a', () =>
      service.recordEvent('1', 'passkey_registered', { deviceName: 'YubiKey' })
    );

    expect(await service.unseenEvents('1', 'session-a')).toEqual([]);

    const events = await service.recentEvents('1', 'session-a');
    expect(events.map((e) => e.type).sort()).toEqual(['passkey_registered', 'recovery_code_used']);
    // The caller already knows: listed, but nothing for "Mark all as seen" to clear.
    expect(events.every((e) => e.isNew === false && e.canMarkSeen === false)).toBe(true);
    expect(events[0]).not.toHaveProperty('familyId');
  });

  test("marks another login's unseen events as new, and seen ones as not new", async () => {
    const { service, events: rows, login, act } = setup();
    login('session-a', 'family-a');
    login('session-b', 'family-b');
    await act('session-b', () => service.recordEvent('1', 'challenge_failed'));
    await act('session-b', () => service.recordEvent('1', 'device_trusted'));
    rows.find((e) => e.type === 'device_trusted')!.seenAt = new Date();

    const events = await service.recentEvents('1', 'session-a');

    expect(Object.fromEntries(events.map((e) => [e.type, e.isNew]))).toEqual({
      challenge_failed: true,
      device_trusted: false,
    });
  });

  test('offers to clear only what markEventsSeen would clear while an older login is live', async () => {
    // A phone logs in beside a live desktop login. An unseen failed code from before the phone's
    // login is new to it, but only the desktop may clear it, so "Mark all as seen" must not be
    // offered for it: the click would clear nothing and the button would look broken.
    const { service, events: rows, login, act } = setup();
    login('desktop', 'family-desktop', minutesAgo(60));
    await act(undefined, () => service.recordEvent('1', 'challenge_failed'));
    rows[0].createdAt = minutesAgo(10);
    login('phone', 'family-phone', minutesAgo(5));
    await act(undefined, () => service.recordEvent('1', 'unlocked', { byUserId: '9' }));

    const events = await service.recentEvents('1', 'phone');
    const byType = Object.fromEntries(events.map((e) => [e.type, e]));
    expect(byType.challenge_failed).toMatchObject({ isNew: true, canMarkSeen: false });
    expect(byType.unlocked).toMatchObject({ isNew: true, canMarkSeen: true });

    // canMarkSeen agrees with what markEventsSeen actually does.
    await service.markEventsSeen('1', undefined, 'phone');
    expect(rows.find((e) => e.type === 'challenge_failed')!.seenAt).toBeNull();
    expect(rows.find((e) => e.type === 'unlocked')!.seenAt).not.toBeNull();
    const after = await service.recentEvents('1', 'phone');
    expect(after.some((e) => e.canMarkSeen)).toBe(false);

    // The older login can clear it.
    const desktop = await service.recentEvents('1', 'desktop');
    expect(desktop.find((e) => e.type === 'challenge_failed')).toMatchObject({
      canMarkSeen: true,
    });
  });

  test('the only live login may clear events from before it began', async () => {
    const { service, events: rows, login, act } = setup();
    await act(undefined, () => service.recordEvent('1', 'reset', { byUserId: '9' }));
    rows[0].createdAt = minutesAgo(30);
    login('session-a', 'family-a', minutesAgo(1));

    const [event] = await service.recentEvents('1', 'session-a');

    expect(event).toMatchObject({ type: 'reset', isNew: true, canMarkSeen: true });
  });

  test("returns only the caller's own events, never another user's", async () => {
    const { service } = setup();
    await service.recordEvent('1', 'enabled');
    await service.recordEvent('2', 'disabled');
    await service.recordEvent('2', 'challenge_failed');

    const mine = await service.recentEvents('1');
    const theirs = await service.recentEvents('2');

    expect(mine.map((e) => e.type)).toEqual(['enabled']);
    expect(theirs.map((e) => e.type).sort()).toEqual(['challenge_failed', 'disabled']);
  });

  test('never lists the acknowledgement marker, lists newest first, and caps the list', async () => {
    const { service, events: rows } = setup();
    await service.issueRecoveryCodes('1');
    for (let i = 0; i < RECENT_EVENTS_LIMIT + 5; i += 1) {
      await service.recordEvent('1', 'challenge_failed');
    }
    rows.forEach((row, index) => {
      row.createdAt = new Date(Date.UTC(2026, 0, 1, 0, index));
    });

    const events = await service.recentEvents('1');

    expect(events).toHaveLength(RECENT_EVENTS_LIMIT);
    expect(events.some((e) => (e.type as string) === 'recovery_codes_issued')).toBe(false);
    const times = events.map((e) => Date.parse(e.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });
});

describe('mfa service: notices and acknowledgement', () => {
  const setup = () => {
    const fixture = buildMfaFixture();
    const service = createMfaService(defaultDeps(fixture.strapi));
    return { ...fixture, service };
  };

  test("unseenEvents returns only the caller's events that have not been marked seen", async () => {
    const { service, events } = setup();
    await service.recordEvent('1', 'enabled');
    await service.recordEvent('1', 'disabled');
    await service.recordEvent('2', 'enabled');
    // Already seen: must not come back from `unseenEvents`.
    events.find((e) => String(e.userId) === '1' && e.type === 'disabled')!.seenAt = new Date();

    const notices = await service.unseenEvents('1');

    // Mapped to the public shape, not the raw row: no `userId` (redundant -- it is always the
    // caller's own), and `createdAt` serialised to a string.
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ type: 'enabled', seenAt: null });
    expect(notices[0]).not.toHaveProperty('userId');
    expect(typeof notices[0].createdAt).toBe('string');
  });

  test('unseenEvents lists the newest event first', async () => {
    const { service, events } = setup();
    await service.recordEvent('1', 'enabled');
    await service.recordEvent('1', 'challenge_failed');
    await service.recordEvent('1', 'disabled');
    // Insertion order is oldest first; same-millisecond rows fall back to the id tiebreaker.
    events.find((e) => e.type === 'enabled')!.createdAt = new Date('2026-01-01T00:00:00Z');
    events.find((e) => e.type === 'challenge_failed')!.createdAt = new Date('2026-01-03T00:00:00Z');
    events.find((e) => e.type === 'disabled')!.createdAt = new Date('2026-01-02T00:00:00Z');

    const notices = await service.unseenEvents('1');

    expect(notices.map((n) => n.type)).toEqual(['challenge_failed', 'disabled', 'enabled']);
  });

  test('unseenEvents never returns the recovery_codes_issued acknowledgement marker', async () => {
    const { service } = setup();
    // `issueRecoveryCodes` records a `recovery_codes_issued` marker as a side effect.
    await service.issueRecoveryCodes('1');
    await service.recordEvent('1', 'enabled');

    const notices = await service.unseenEvents('1');

    expect(notices).toHaveLength(1);
    expect(notices[0].type).toBe('enabled');
  });

  test("markEventsSeen with no ids marks every one of the caller's notices, and no one else's, but never the marker", async () => {
    const { service, events } = setup();
    await service.recordEvent('1', 'enabled');
    await service.recordEvent('1', 'challenge_failed');
    await service.issueRecoveryCodes('1'); // a recovery_codes_issued marker for user '1'
    await service.recordEvent('2', 'enabled');

    await service.markEventsSeen('1');

    const callerNotices = events.filter(
      (e) => String(e.userId) === '1' && e.type !== 'recovery_codes_issued'
    );
    expect(callerNotices.every((e) => e.seenAt instanceof Date)).toBe(true);
    expect(
      events.find((e) => String(e.userId) === '1' && e.type === 'recovery_codes_issued')!.seenAt
    ).toBeNull();
    expect(events.find((e) => String(e.userId) === '2')!.seenAt).toBeNull();
  });

  test("markEventsSeen with ids only touches the calling user's rows, even when a foreign id is included", async () => {
    const { service, events } = setup();
    await service.recordEvent('1', 'enabled');
    await service.recordEvent('2', 'enabled');
    const callerEvent = events.find((e) => String(e.userId) === '1')!;
    // An id genuinely belonging to another user, deliberately included in the caller's own
    // request -- the property this test exists to prove is that `userId` is always part of the
    // `where`, so an `ids` array can only ever narrow the caller's own rows, never reach past them.
    const foreignEvent = events.find((e) => String(e.userId) === '2')!;

    await service.markEventsSeen('1', [callerEvent.id, foreignEvent.id]);

    expect(events.find((e) => e.id === callerEvent.id)!.seenAt).toBeInstanceOf(Date);
    expect(events.find((e) => e.id === foreignEvent.id)!.seenAt).toBeNull();
  });

  test('markEventsSeen with only a foreign id touches nothing', async () => {
    const { service, events } = setup();
    await service.recordEvent('2', 'enabled');
    const foreignEvent = events.find((e) => String(e.userId) === '2')!;

    await service.markEventsSeen('1', [foreignEvent.id]);

    expect(events.find((e) => e.id === foreignEvent.id)!.seenAt).toBeNull();
  });

  test("markEventsSeen with the marker row's own id in ids does not acknowledge it", async () => {
    const { service, events } = setup();
    await service.issueRecoveryCodes('1');
    const marker = events.find((e) => e.type === 'recovery_codes_issued')!;

    await service.markEventsSeen('1', [marker.id]);

    expect(events.find((e) => e.id === marker.id)!.seenAt).toBeNull();
    expect(await service.areCodesAcknowledged('1')).toBe(false);
  });

  test('a fresh recovery-code issuance is unacknowledged', async () => {
    const { service } = setup();
    await service.issueRecoveryCodes('1');

    expect(await service.areCodesAcknowledged('1')).toBe(false);
  });

  test('completing enrolment leaves the freshly issued codes unacknowledged, and acknowledging flips it', async () => {
    const { strapi } = buildMfaFixture();
    const service = createMfaService(defaultDeps(strapi));

    const { secret } = await service.beginEnrolment('1');
    const code = generateTotp({ secret: base32Decode(secret) });
    await service.completeEnrolment('1', code);

    expect(await service.areCodesAcknowledged('1')).toBe(false);

    await service.acknowledgeCodes('1');

    expect(await service.areCodesAcknowledged('1')).toBe(true);
  });

  test('regenerating issues a fresh marker, so the new codes read as unacknowledged again', async () => {
    const { service } = setup();
    await service.issueRecoveryCodes('1');
    await service.acknowledgeCodes('1');
    expect(await service.areCodesAcknowledged('1')).toBe(true);

    await service.issueRecoveryCodes('1'); // regenerate

    expect(await service.areCodesAcknowledged('1')).toBe(false);
  });

  test("areCodesAcknowledged for one account is unaffected by another account's acknowledgement", async () => {
    const { service } = setup();
    await service.issueRecoveryCodes('1');
    await service.issueRecoveryCodes('2');

    await service.acknowledgeCodes('2');

    expect(await service.areCodesAcknowledged('1')).toBe(false);
    expect(await service.areCodesAcknowledged('2')).toBe(true);
  });

  test('areCodesAcknowledged is false for an account that has never had codes issued', async () => {
    const { service } = setup();

    expect(await service.areCodesAcknowledged('1')).toBe(false);
  });
});

describe('mfa service: assertFactor and disable', () => {
  const CORRECT_PASSWORD = 'correct-password';

  const setup = (options: { unreadableSecret?: boolean } = {}) => {
    const fixture = buildMfaFixture();
    const secret = generateTotpSecret();
    const user = fixture.users.get('1')!;
    user.password = 'hashed-password';
    user.mfaSecret = `enc:${base32Encode(secret)}`;
    user.mfaEnabledAt = new Date();

    const decrypt = vi.fn((v: string) => (options.unreadableSecret ? null : v.slice(4)));
    // Doubles as both the account-password check (`hash === 'hashed-password'`) and
    // `consumeRecoveryCode`'s candidate comparison (`hash === 'h:' + plain`, matching
    // `hashPassword` below).
    const validatePassword = vi.fn(
      async (plain: string, hash: string) =>
        (hash === 'hashed-password' && plain === CORRECT_PASSWORD) || hash === `h:${plain}`
    );

    const service = createMfaService({
      strapi: fixture.strapi as unknown as Core.Strapi,
      encryption: { encrypt: (v: string) => `enc:${v}`, decrypt },
      auth: { validatePassword, hashPassword: async (plain: string) => `h:${plain}` },
    });

    return {
      ...fixture,
      service,
      secret,
      validCode: () => generateTotp({ secret }),
    };
  };

  describe('assertFactor', () => {
    test('`only` narrows the check to the kind named, never widens it', async () => {
      const { service, validCode } = setup();
      const [recovery] = await service.issueRecoveryCodes('1');

      await expect(service.assertFactor('1', validCode(), 'recovery')).rejects.toThrow(
        /invalid code/i
      );
      await expect(service.assertFactor('1', recovery, 'totp')).rejects.toThrow(/invalid code/i);
      await expect(service.assertFactor('1', recovery, 'recovery')).resolves.toBeUndefined();
    });

    test('accepts the correct password with a valid totp code', async () => {
      const { service, validCode } = setup();

      await expect(service.assertFactor('1', validCode())).resolves.toBeUndefined();
    });

    test('accepts the correct password with a valid recovery code and records its use', async () => {
      const { service, events } = setup();
      const [code] = await service.issueRecoveryCodes('1');

      await expect(service.assertFactor('1', code)).resolves.toBeUndefined();
      expect(events.filter((e) => e.type === 'recovery_code_used')).toHaveLength(1);
    });

    test('rejects a wrong code and records a challenge_failed event', async () => {
      const { service, events } = setup();

      await expect(service.assertFactor('1', '000000')).rejects.toThrow(/invalid code/i);
      expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(1);
    });

    // The same normalisation `verifyChallenge` needs, for the same reason: the dispatch
    // normalises to choose a branch, so `verifyTotpForUser` must receive the normalised code too,
    // or a display-formatted code with an internal space fails `verifyTotp`'s digit check having
    // dispatched to the right branch.
    test('a totp code typed with a display-format space still verifies', async () => {
      const { service, validCode } = setup();
      const code = validCode();
      const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;

      await expect(service.assertFactor('1', spaced)).resolves.toBeUndefined();
    });

    test('a spent totp step cannot be replayed here either', async () => {
      const { service, validCode } = setup();
      const code = validCode();

      await expect(service.assertFactor('1', code)).resolves.toBeUndefined();
      await expect(service.assertFactor('1', code)).rejects.toThrow(/invalid code/i);
    });

    test('a totp-shaped code against an unreadable secret propagates the actionable error, charging neither tier', async () => {
      const { service, events } = setup({ unreadableSecret: true });

      await expect(service.assertFactor('1', '123456')).rejects.toThrow(/could not be read/i);
      // Unlike an ordinary wrong code, this never reaches the record-and-throw fallthrough: the
      // fault is the deployment's (a rotated ENCRYPTION_KEY), not an attacker's guess.
      expect(events).toHaveLength(0);
    });

    test('a recovery code still works when the totp secret is unreadable', async () => {
      const { service, events } = setup({ unreadableSecret: true });
      const [code] = await service.issueRecoveryCodes('1');

      await expect(service.assertFactor('1', code)).resolves.toBeUndefined();
      expect(events.filter((e) => e.type === 'recovery_code_used')).toHaveLength(1);
    });

    test('is throttled once the account-wide failure cap is reached, before any code is evaluated', async () => {
      const { service } = setup();
      const cap = MFA_DEFAULTS.maxUserAttempts;

      for (let i = 0; i < cap; i += 1) {
        await expect(service.assertFactor('1', '000000')).rejects.toThrow(/invalid code/i);
      }

      await expect(service.assertFactor('1', '000000')).rejects.toBeInstanceOf(
        errors.RateLimitError
      );
    });
  });

  describe('disable', () => {
    test('clears the secret, enrolment timestamp and last-used step, and deletes recovery codes and challenges', async () => {
      const { service, users, recoveryRows, challenges } = setup();
      await service.issueRecoveryCodes('1');
      await service.createChallenge('1');

      await service.disable('1');

      const user = users.get('1')!;
      expect(user.mfaSecret).toBeNull();
      expect(user.mfaEnabledAt).toBeNull();
      expect(user.mfaLastUsedStep).toBeNull();
      expect(recoveryRows.filter((r) => String(r.userId) === '1')).toHaveLength(0);
      expect(challenges.filter((c) => String(c.userId) === '1')).toHaveLength(0);
    });

    test("disabling one account leaves another account's recovery codes and challenges alone", async () => {
      const { service, recoveryRows, challenges } = setup();
      await service.issueRecoveryCodes('1');
      await service.createChallenge('1');
      await service.issueRecoveryCodes('2');
      await service.createChallenge('2');

      await service.disable('1');

      expect(recoveryRows.filter((r) => String(r.userId) === '2').length).toBeGreaterThan(0);
      expect(challenges.filter((c) => String(c.userId) === '2')).toHaveLength(1);
    });

    test('a failing last statement rolls back the recovery-code and challenge deletes, so there is no permanent lockout', async () => {
      // The last of `disable`'s statements, the user state update, is made to reject. Without a
      // transaction the deletes before it would already have committed by the time this throws,
      // leaving the account half torn down: its factors gone or kept, but its recovery codes gone.
      //
      // Also seeds one trusted-device row for this user: `disable` runs the trusted-device clear
      // inside the same transaction as the recovery-code and challenge deletes, and this
      // is the only test that proves the rollback actually reaches it -- a failure of the last
      // statement here must leave the trust in place, exactly as it leaves the recovery codes and
      // challenges in place. Seeded directly through `trustedMocks.create`, bypassing
      // `trustDevice`'s settings/store lookup, since the delete this proves has no such dependency.
      const { strapi, recoveryRows, challenges, trustedRows, trustedMocks, stateMocks } =
        buildMfaFixture();
      stateMocks.updateMany.mockRejectedValue(new Error('connection dropped'));
      const service = createMfaService(defaultDeps(strapi));

      await service.issueRecoveryCodes('1');
      await service.createChallenge('1');
      await trustedMocks.create({
        data: {
          userId: '1',
          tokenHash: 'hash-1',
          deviceId: null,
          deviceName: null,
          expiresAt: new Date(Date.now() + 86_400_000),
          lastUsedAt: null,
        },
      });
      const codesBefore = recoveryRows.filter((r) => String(r.userId) === '1').length;
      const challengesBefore = challenges.filter((c) => String(c.userId) === '1').length;
      expect(codesBefore).toBeGreaterThan(0);
      expect(challengesBefore).toBeGreaterThan(0);
      expect(trustedRows.filter((r) => String(r.userId) === '1')).toHaveLength(1);

      await expect(service.disable('1')).rejects.toThrow(/connection dropped/);

      // Rolled back, not merely "not yet deleted": a real transaction undoes the earlier deletes
      // too when the final statement fails -- the trusted-device row included, since it is deleted
      // inside the very same transaction callback.
      expect(recoveryRows.filter((r) => String(r.userId) === '1')).toHaveLength(codesBefore);
      expect(challenges.filter((c) => String(c.userId) === '1')).toHaveLength(challengesBefore);
      expect(trustedRows.filter((r) => String(r.userId) === '1')).toHaveLength(1);
    });

    test('deletes the trusted devices too', async () => {
      const stored = { trustedDevices: { enabled: true, days: 30 } };
      const fixture = buildMfaFixture({
        strapiOverrides: {
          store: vi.fn(() => ({ get: vi.fn(async () => stored), set: vi.fn() })),
        },
      });
      fixture.users.set('2', { id: 2, email: 'other@doe.com', password: 'hashed' });
      const service = createMfaService(defaultDeps(fixture.strapi));
      await service.trustDevice('1', {});
      await service.trustDevice('2', {});

      await service.disable('1');

      expect(fixture.trustedRows.map((r) => String(r.userId))).toEqual(['2']);
    });

    test('disable deletes the account passkeys and the pending ceremony', async () => {
      const { strapi, users, passkeyRows, recoveryRows, challenges } = buildMfaFixture();
      const service = createMfaService(defaultDeps(strapi));
      users.get('1')!.mfaPasskeyChallenge = 'pending-ceremony';
      users.get('1')!.mfaPasskeyChallengeExpiresAt = new Date(Date.now() + 300_000);
      passkeyRows.push({
        id: 1,
        userId: '1',
        credentialId: 'cred-1',
        publicKey: 'AQID',
        counter: 0,
        transports: null,
        name: 'Phone',
        lastUsedAt: null,
        createdAt: new Date(),
      });
      passkeyRows.push({
        id: 2,
        userId: '2',
        credentialId: 'cred-2',
        publicKey: 'AQID',
        counter: 0,
        transports: null,
        name: 'Somebody else',
        lastUsedAt: null,
        createdAt: new Date(),
      });

      await service.disable('1');

      expect(passkeyRows.map((r) => String(r.userId))).toEqual(['2']);
      expect(users.get('1')!.mfaPasskeyChallenge).toBeNull();
      expect(users.get('1')!.mfaPasskeyChallengeExpiresAt).toBeNull();
      expect(recoveryRows).toHaveLength(0);
      expect(challenges).toHaveLength(0);
    });

    test('a failing last statement rolls the passkey deletion back with everything else', async () => {
      // Same reason `disable` is wrapped: all of it lands or none does.
      const { strapi, passkeyRows, stateMocks } = buildMfaFixture();
      stateMocks.updateMany.mockRejectedValue(new Error('connection dropped'));
      const service = createMfaService(defaultDeps(strapi));
      passkeyRows.push({
        id: 1,
        userId: '1',
        credentialId: 'cred-1',
        publicKey: 'AQID',
        counter: 0,
        transports: null,
        name: 'Phone',
        lastUsedAt: null,
        createdAt: new Date(),
      });

      await expect(service.disable('1')).rejects.toThrow('connection dropped');
      expect(passkeyRows).toHaveLength(1);
    });
  });

  describe('the last factor going signs the other devices out first', () => {
    const session = (sessionId: string, familyId: string) => ({
      sessionId,
      familyId,
      userId: '1',
      deviceId: 'client-chosen-device',
      origin: 'admin',
      expiresAt: new Date(),
    });

    /** A session store holding the caller's login; `failing` makes eviction throw. */
    const withSessions = (strapi: Record<string, unknown>, { failing = false } = {}) => {
      const order: string[] = [];
      const fail = () => {
        if (failing) {
          throw new Error('session store down');
        }
      };
      const invalidateRefreshToken = vi.fn(async () => {
        fail();
        order.push('evict:all');
      });
      const invalidateOtherFamilies = vi.fn(async (_userId: string, keep: string) => {
        fail();
        order.push(`evict:all-but:${keep}`);
      });
      strapi.sessionManager = Object.assign(
        vi.fn(() => ({
          findSession: vi.fn(async (id: string) =>
            id === 's-current' ? session('s-current', 'family-current') : null
          ),
          invalidateOtherFamilies,
          invalidateRefreshToken,
        })),
        { hasOrigin: () => true }
      );
      return { invalidateRefreshToken, invalidateOtherFamilies, order };
    };

    test('disable keeps the caller device, evicts the others, then records and announces', async () => {
      const { service, strapi, events, factorMocks } = setup();
      const { invalidateOtherFamilies, order } = withSessions(strapi as never);
      const original = factorMocks.deleteMany.getMockImplementation()!;
      factorMocks.deleteMany.mockImplementation(async (args: any) => {
        order.push('remove');
        return original(args);
      });

      await service.disable('1', {
        keepSessionId: 's-current',
        metadata: { deviceName: 'Firefox' },
      });

      expect(invalidateOtherFamilies).toHaveBeenCalledTimes(1);
      expect(invalidateOtherFamilies).toHaveBeenCalledWith('1', 'family-current');
      expect(order[0]).toBe('evict:all-but:family-current');
      expect(order).toContain('remove');
      expect(events).toEqual([
        expect.objectContaining({ type: 'disabled', metadata: { deviceName: 'Firefox' } }),
      ]);
      expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.disabled', { userId: '1' });
      await expect(service.isEnrolled('1')).resolves.toBe(false);
    });

    test('disable without a caller session signs every device out', async () => {
      const { service, strapi } = setup();
      const { invalidateRefreshToken } = withSessions(strapi as never);

      await service.disable('1');

      expect(invalidateRefreshToken).toHaveBeenCalledWith('1');
    });

    test('a failed eviction leaves the factor, codes and trust in place and records nothing', async () => {
      const { service, strapi, events, recoveryRows, totpRows } = setup();
      await service.issueRecoveryCodes('1');
      events.splice(0, events.length);
      const codes = recoveryRows.length;
      withSessions(strapi as never, { failing: true });

      await expect(service.disable('1', { keepSessionId: 's-current' })).rejects.toThrow(
        'session store down'
      );

      await expect(service.isEnrolled('1')).resolves.toBe(true);
      expect(totpRows.filter((row) => row.status === 'active')).toHaveLength(1);
      expect(recoveryRows).toHaveLength(codes);
      expect(events).toHaveLength(0);
      expect(strapi.eventHub.emit).not.toHaveBeenCalledWith('admin.mfa.disabled', {
        userId: '1',
      });
    });

    test('a deployment without admin sessions cannot disable', async () => {
      const { service, strapi, events } = setup();
      (strapi as any).sessionManager = undefined;

      await expect(service.disable('1')).rejects.toThrow(/could not be signed out/);
      await expect(service.isEnrolled('1')).resolves.toBe(true);
      expect(events).toHaveLength(0);
    });

    test('removing the last factor app with a failed eviction keeps the app', async () => {
      const { service, strapi, events, totpRows } = setup();
      withSessions(strapi as never, { failing: true });

      await expect(
        service.removeTotp('1', { required: false, keepSessionId: 's-current' })
      ).rejects.toThrow('session store down');

      expect(totpRows.filter((row) => row.status === 'active')).toHaveLength(1);
      expect(events).toHaveLength(0);
      expect(strapi.eventHub.emit).not.toHaveBeenCalled();
    });

    test('removing the last factor app signs the others out and records a disable', async () => {
      const { service, strapi, events } = setup();
      const { invalidateOtherFamilies } = withSessions(strapi as never);

      await expect(
        service.removeTotp('1', { required: false, keepSessionId: 's-current' })
      ).resolves.toEqual({ lastFactor: true });

      expect(invalidateOtherFamilies).toHaveBeenCalledWith('1', 'family-current');
      expect(events.map((e) => e.type)).toEqual(['disabled']);
      expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.disabled', { userId: '1' });
    });

    test('removing the only passkey with a failed eviction keeps the passkey', async () => {
      const { service, strapi, events, users, passkeyRows } = setup();
      users.get('1')!.mfaSecret = null;
      users.get('1')!.mfaEnabledAt = null;
      passkeyRows.push({
        id: 1,
        userId: '1',
        credentialId: 'cred-1',
        publicKey: 'AQID',
        counter: 0,
        transports: null,
        name: 'Phone',
        lastUsedAt: null,
        createdAt: new Date(),
      });
      withSessions(strapi as never, { failing: true });

      await expect(
        service.deletePasskey('1', '1', { required: false, keepSessionId: 's-current' })
      ).rejects.toThrow('session store down');

      expect(passkeyRows).toHaveLength(1);
      expect(events).toHaveLength(0);
      expect(strapi.eventHub.emit).not.toHaveBeenCalled();
    });

    test('a reset whose eviction fails leaves the factor and records nothing', async () => {
      const { service, strapi, events } = setup();
      withSessions(strapi as never, { failing: true });

      await expect(service.resetUser('1', { byUserId: '9' })).rejects.toThrow('session store down');

      await expect(service.isEnrolled('1')).resolves.toBe(true);
      expect(events).toHaveLength(0);
      expect(strapi.eventHub.emit).not.toHaveBeenCalled();
    });
  });

  describe('removeTotp', () => {
    /** Passkeys on in the organisation settings. */
    const withPasskeysOn = (strapi: Record<string, unknown>) => {
      strapi.store = vi.fn(() => ({
        get: vi.fn(async () => ({ passkeys: { enabled: true } })),
        set: vi.fn(),
      }));
    };
    /** A passkey-capable deployment: passkeys on, and the relying party resolves. */
    const withRelyingParty = (strapi: { config: { get: Mock } }) => {
      withPasskeysOn(strapi as never);
      const original = strapi.config.get.getMockImplementation()!;
      strapi.config.get.mockImplementation((path: string, defaultValue?: unknown) =>
        path === 'admin.absoluteUrl'
          ? 'https://cms.example.com/admin'
          : original(path, defaultValue)
      );
    };
    const seedPasskey = (rows: PasskeyRowFixture[]) =>
      rows.push({
        id: 1,
        userId: '1',
        credentialId: 'cred-1',
        publicKey: 'AQID',
        counter: 0,
        transports: null,
        name: 'Phone',
        lastUsedAt: null,
        createdAt: new Date(),
      });

    test('removes the app only: the passkeys and recovery codes stay', async () => {
      const { service, strapi, passkeyRows, totpRows } = setup();
      withRelyingParty(strapi as never);
      seedPasskey(passkeyRows);
      await service.issueRecoveryCodes('1');

      await expect(service.isTotpLastFactor('1')).resolves.toBe(false);
      await expect(service.removeTotp('1', { required: false })).resolves.toEqual({
        lastFactor: false,
      });

      expect(totpRows).toHaveLength(0);
      expect(passkeyRows).toHaveLength(1);
      await expect(service.countUnusedRecoveryCodes('1')).resolves.toBeGreaterThan(0);
      await expect(service.isEnrolled('1')).resolves.toBe(true);
    });

    test('as the last factor it leaves the account as disable does', async () => {
      const { service, totpRows, recoveryRows } = setup();
      await service.issueRecoveryCodes('1');

      await expect(service.isTotpLastFactor('1')).resolves.toBe(true);
      await expect(service.removeTotp('1', { required: false })).resolves.toEqual({
        lastFactor: true,
      });

      expect(totpRows).toHaveLength(0);
      expect(recoveryRows).toHaveLength(0);
      await expect(service.isEnrolled('1')).resolves.toBe(false);
    });

    test('is refused while the passkeys left behind could not be used to log in', async () => {
      // No relying party: the passkeys are stored but no ceremony can run
      const { service, strapi, passkeyRows, totpRows } = setup();
      withPasskeysOn(strapi as never);
      seedPasskey(passkeyRows);

      await expect(service.removeTotp('1', { required: false })).rejects.toMatchObject({
        details: { code: MFA_ERROR_CODES.TOTP_ONLY_USABLE_FACTOR },
      });
      expect(totpRows).toHaveLength(1);
    });

    // Two removals at once (the app here, the only passkey in another request) each read the
    // other factor as still there before either deletes. The decision is made again after the
    // delete, inside the transaction, so the loser of that race rolls back.
    test('a required account cannot lose its last factor to two concurrent removals', async () => {
      const { service, strapi, passkeyRows, totpRows, factorMocks } = setup();
      withRelyingParty(strapi as never);
      seedPasskey(passkeyRows);
      const original = factorMocks.deleteMany.getMockImplementation()!;
      factorMocks.deleteMany.mockImplementationOnce(async (args: any) => {
        // The other request's removal of the passkey commits first
        passkeyRows.splice(0, passkeyRows.length);
        return original(args);
      });

      await expect(service.removeTotp('1', { required: true })).rejects.toMatchObject({
        details: { code: MFA_ERROR_CODES.REQUIRED },
      });
      // Rolled back: the app is still there
      expect(totpRows.filter((row) => row.status === 'active')).toHaveLength(1);
    });

    test('the removals of one account are serialised by a lock on its state row', async () => {
      const { service, strapi, passkeyRows, factorMocks } = setup();
      withRelyingParty(strapi as never);
      seedPasskey(passkeyRows);
      const order: string[] = [];
      const forUpdate = vi.fn();
      const builder: any = {
        select: () => builder,
        where: () => builder,
        forUpdate() {
          forUpdate();
          return builder;
        },
        async execute() {
          order.push('lock');
          return [];
        },
      };
      (strapi as any).db.dialect = { client: 'postgres' };
      (strapi as any).db.queryBuilder = vi.fn(() => builder);
      const original = factorMocks.deleteMany.getMockImplementation()!;
      factorMocks.deleteMany.mockImplementation(async (args: any) => {
        order.push('delete');
        return original(args);
      });

      await service.removeTotp('1', { required: true });

      expect((strapi as any).db.queryBuilder).toHaveBeenCalledWith('admin::mfa-user-state');
      expect(forUpdate).toHaveBeenCalled();
      expect(order.slice(0, 2)).toEqual(['lock', 'delete']);
    });

    test('is refused for an account with no app', async () => {
      const { service, users } = setup();
      users.get('1')!.mfaSecret = null;
      users.get('1')!.mfaEnabledAt = null;

      await expect(service.removeTotp('1', { required: false })).rejects.toThrow(/not set up/i);
    });

    test('a passkey-only account answers a code check with a recovery code, never a TOTP code', async () => {
      const { service, strapi, passkeyRows, validCode } = setup();
      withRelyingParty(strapi as never);
      seedPasskey(passkeyRows);
      const [recovery] = await service.issueRecoveryCodes('1');
      await service.removeTotp('1', { required: false });

      await expect(service.assertFactor('1', validCode())).rejects.toMatchObject({
        details: { code: MFA_ERROR_CODES.INVALID_CODE },
      });
      await expect(service.assertFactor('1', recovery)).resolves.toBeUndefined();
    });
  });
});

describe('mfa notifications', () => {
  const setup = (strapiOverrides: Record<string, unknown> = {}) => {
    const fixture = buildMfaFixture({ strapiOverrides });
    const service = createMfaService(defaultDeps(fixture.strapi));
    return { ...fixture, service };
  };

  /** Lets the fire-and-forget email half of `notify` run to completion before assertions. */
  const flushMicrotasks = () =>
    new Promise((resolve) => {
      setImmediate(resolve);
    });

  test('a throwing email provider does not fail the operation', async () => {
    const sendTemplatedEmail = vi.fn().mockRejectedValue(new Error('smtp down'));
    const { strapi, service } = setup({
      plugin: vi.fn(() => ({ service: vi.fn(() => ({ sendTemplatedEmail })) })),
    });

    // Non-throwing and never rejecting: the caller (e.g. `verifyChallenge`) must never see this
    // failure. `notify` returns nothing; `sendNotice`, which the CLI reset awaits, always resolves.
    expect(service.notify('1', 'enabled')).toBeUndefined();
    await expect(service.sendNotice('1', 'enabled')).resolves.toBeUndefined();
    await flushMicrotasks();

    expect(sendTemplatedEmail).toHaveBeenCalled();
    expect(strapi.log.error).toHaveBeenCalledWith(
      'Failed to send the two-factor change notification',
      expect.any(Error)
    );
  });

  // `sendNotice` must return a promise that tracks the email, not send it from a detached async
  // IIFE. The CLI reset command waits for it through `settlePendingNotices` and then calls
  // `process.exit(0)`, which tears the process down before an untracked promise resolves -- the
  // reset email silently never sends.
  test("sendNotice's returned promise resolves only after the email settles", async () => {
    let releaseEmail: (() => void) | undefined;
    const sendTemplatedEmail = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseEmail = resolve;
        })
    );
    const { service } = setup({
      plugin: vi.fn(() => ({ service: vi.fn(() => ({ sendTemplatedEmail })) })),
    });

    let settled = false;
    const notifyPromise = service.sendNotice('1', 'enabled').then(() => {
      settled = true;
    });

    await flushMicrotasks();
    expect(settled).toBe(false);

    releaseEmail!();
    await notifyPromise;
    expect(settled).toBe(true);
  });

  test("sendNotice's returned promise still resolves (never rejects) when the email provider rejects", async () => {
    const sendTemplatedEmail = vi.fn().mockRejectedValue(new Error('smtp down'));
    const { service } = setup({
      plugin: vi.fn(() => ({ service: vi.fn(() => ({ sendTemplatedEmail })) })),
    });

    await expect(service.sendNotice('1', 'enabled')).resolves.toBeUndefined();
  });

  test("sendNotice's returned promise resolves immediately for challenge_failed, which sends no email", async () => {
    const { service } = setup();

    await expect(service.sendNotice('1', 'challenge_failed')).resolves.toBeUndefined();
  });

  test('emits the eventHub event even when the email plugin is entirely missing', async () => {
    const { strapi, service } = setup({ plugin: undefined });

    expect(() => service.notify('1', 'enabled')).not.toThrow();
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.enabled', { userId: '1' });

    // `strapi.plugin` being undefined throws inside the fire-and-forget block (many self-hosted
    // instances never configure a provider at all) -- caught and logged, never escaping `notify`.
    await flushMicrotasks();
    expect(strapi.log.error).toHaveBeenCalledWith(
      'Failed to send the two-factor change notification',
      expect.any(Error)
    );
  });

  test('never includes a code or secret in the event payload', async () => {
    const { strapi, service } = setup();

    service.notify('1', 'reset');
    await flushMicrotasks();

    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.reset', { userId: '1' });
    const [, payload] = (strapi.eventHub.emit as Mock).mock.calls[0];
    // Exactly `{ userId }` -- not a subset match: a mutant that also attached the code, the
    // secret or the otpauth URI onto this payload must fail here, not just onto a `toMatchObject`
    // that would let extra keys through unnoticed.
    expect(payload).toEqual({ userId: '1' });
  });

  test('the user lookup selects only the two columns the email needs', async () => {
    const { service, userMocks } = setup();

    service.notify('1', 'enabled');
    await flushMicrotasks();

    // Not the password hash, not the encrypted TOTP secret sitting on the same row -- just enough
    // to address and greet the recipient.
    expect(userMocks.findOne).toHaveBeenCalledWith({
      where: { id: '1' },
      select: ['email', 'firstname'],
    });
  });

  test('challenge_failed emits an eventHub event but sends no email', async () => {
    const sendTemplatedEmail = vi.fn().mockResolvedValue(undefined);
    const { strapi, service } = setup({
      plugin: vi.fn(() => ({ service: vi.fn(() => ({ sendTemplatedEmail })) })),
    });

    service.notify('1', 'challenge_failed');
    await flushMicrotasks();

    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.challenge.failed', {
      userId: '1',
    });
    // The property the email-only-for-changes rule exists for: a failed challenge is a notice,
    // not a change, and mailing every wrong code would let anyone who merely knows the password
    // flood the account holder's inbox.
    expect(sendTemplatedEmail).not.toHaveBeenCalled();
  });

  test('recovery_codes_regenerated reaches the audit log hub under its dotted name, with no email', async () => {
    const sendTemplatedEmail = vi.fn().mockResolvedValue(undefined);
    const { strapi, service } = setup({
      plugin: vi.fn(() => ({ service: vi.fn(() => ({ sendTemplatedEmail })) })),
    });

    service.notify('1', 'recovery_codes_regenerated');
    await flushMicrotasks();

    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.recovery.codes.regenerated', {
      userId: '1',
    });
    // Like a passkey being added: a notice and an audit row, not one of the four changes to the
    // factor itself that are mailed.
    expect(sendTemplatedEmail).not.toHaveBeenCalled();
  });

  // A request path fires a notice and returns; the email and the hub emit are left running. The
  // admin destroy hook has to be able to wait for them, otherwise their error handlers run after
  // the container is torn down and `strapi.log` itself throws.
  test('settlePendingNotices waits for an in-flight email and hub emit started by notify', async () => {
    let releaseEmail: (() => void) | undefined;
    let releaseEmit: (() => void) | undefined;
    const sendTemplatedEmail = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseEmail = resolve;
        })
    );
    const { strapi, service } = setup({
      plugin: vi.fn(() => ({ service: vi.fn(() => ({ sendTemplatedEmail })) })),
      eventHub: {
        emit: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              releaseEmit = resolve;
            })
        ),
      },
    });

    service.notify('1', 'enabled');
    await flushMicrotasks();
    expect(strapi.eventHub.emit).toHaveBeenCalled();
    expect(sendTemplatedEmail).toHaveBeenCalled();

    let settled = false;
    const settling = service.settlePendingNotices().then(() => {
      settled = true;
    });
    await flushMicrotasks();
    expect(settled).toBe(false);

    releaseEmail!();
    await flushMicrotasks();
    expect(settled).toBe(false);

    releaseEmit!();
    await settling;
    expect(settled).toBe(true);
  });

  test('settlePendingNotices resolves at once when nothing is in flight', async () => {
    const { service } = setup();

    await expect(service.settlePendingNotices()).resolves.toBeUndefined();
  });

  test('settlePendingNotices stops waiting after its timeout so a stuck provider cannot hold shutdown', async () => {
    const sendTemplatedEmail = vi.fn(() => new Promise<void>(() => {}));
    const { service } = setup({
      plugin: vi.fn(() => ({ service: vi.fn(() => ({ sendTemplatedEmail })) })),
    });

    service.notify('1', 'enabled');
    await flushMicrotasks();

    await expect(service.settlePendingNotices({ timeoutMs: 10 })).resolves.toBeUndefined();
  });

  test('a notice failing after the logger is gone does not throw', async () => {
    let rejectEmail: ((error: Error) => void) | undefined;
    const sendTemplatedEmail = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectEmail = reject;
        })
    );
    const { strapi, service } = setup({
      plugin: vi.fn(() => ({ service: vi.fn(() => ({ sendTemplatedEmail })) })),
      eventHub: { emit: vi.fn().mockRejectedValue(new Error('listener failed')) },
    });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    try {
      service.notify('1', 'enabled');
      await flushMicrotasks();

      // What a destroyed container does: resolving the logger throws.
      strapi.log.error = vi.fn(() => {
        throw new Error('Could not resolve service logger');
      });
      rejectEmail!(new Error('smtp down'));

      await expect(service.settlePendingNotices()).resolves.toBeUndefined();
      await flushMicrotasks();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('mfa service: event pruning', () => {
  const setup = () => {
    const fixture = buildMfaFixture();
    const service = createMfaService(defaultDeps(fixture.strapi));
    return { ...fixture, service };
  };

  const NOW = Date.now();

  /** A synthetic `admin::mfa-event` row, `secondsAgo` seconds older than `NOW`. */
  const seedEvent = (
    events: EventRow[],
    userId: string,
    type: string,
    secondsAgo: number
  ): EventRow => {
    const row: EventRow = {
      id: events.length + 1,
      userId,
      type,
      metadata: {},
      seenAt: null,
      createdAt: new Date(NOW - secondsAgo * 1000),
    };
    events.push(row);
    return row;
  };

  test('under the cap, pruning deletes nothing', async () => {
    const { service, events } = setup();
    for (let i = 0; i < MAX_EVENTS_PER_USER; i += 1) {
      seedEvent(events, '1', 'enabled', i);
    }

    await service.pruneEvents('1');

    expect(events).toHaveLength(MAX_EVENTS_PER_USER);
  });

  test('over the cap, exactly the oldest non-protected row is removed from a mixed set', async () => {
    const { service, events } = setup();
    const types = ['enabled', 'disabled', 'recovery_code_used'];
    for (let i = 0; i < MAX_EVENTS_PER_USER; i += 1) {
      seedEvent(events, '1', types[i % types.length], i);
    }
    // One past the cap, and the oldest of all of them.
    const oldest = seedEvent(events, '1', 'enabled', MAX_EVENTS_PER_USER);

    await service.pruneEvents('1');

    expect(events).toHaveLength(MAX_EVENTS_PER_USER);
    expect(events.find((e) => e.id === oldest.id)).toBeUndefined();
  });

  test('pruning a challenge_failed row leaves the throttle as it was', async () => {
    const { service, events, stateRows } = setup();
    for (let i = 0; i < MAX_EVENTS_PER_USER; i += 1) {
      seedEvent(events, '1', 'enabled', i);
    }
    const young = seedEvent(events, '1', 'challenge_failed', MAX_EVENTS_PER_USER + 1);
    setAttemptWindow(stateRows, '1', MFA_DEFAULTS.maxUserAttempts);

    await service.pruneEvents('1');

    // The notice row is pruned like any other; the counter is a column, so it does not move
    expect(events).toHaveLength(MAX_EVENTS_PER_USER);
    expect(events.find((e) => e.id === young.id)).toBeUndefined();
    expect(await service.isAccountThrottled('1')).toBe(true);
  });

  test('only the newest recovery_codes_issued marker survives -- an older one is pruned like any other row', async () => {
    const { service, events } = setup();
    // The entire cap, all newer than either marker below, so both markers rank past the cutoff by
    // age alone and are deletion candidates on rank -- the only question is the exemption.
    for (let i = 0; i < MAX_EVENTS_PER_USER; i += 1) {
      seedEvent(events, '1', 'enabled', i + 1);
    }
    // The newest of the two markers -- still older than every 'enabled' row above, but the one
    // `areCodesAcknowledged` actually reads. Must survive.
    const newestMarker = seedEvent(events, '1', 'recovery_codes_issued', MAX_EVENTS_PER_USER + 1);
    // An older, superseded marker from an earlier enrolment/regenerate. Protects nothing, so it is
    // fair game like any other row past the cutoff.
    const olderMarker = seedEvent(events, '1', 'recovery_codes_issued', MAX_EVENTS_PER_USER + 2);

    await service.pruneEvents('1');

    expect(events).toHaveLength(MAX_EVENTS_PER_USER + 1);
    expect(events.find((e) => e.id === newestMarker.id)).toBeDefined();
    expect(events.find((e) => e.id === olderMarker.id)).toBeUndefined();
  });

  test('recordEvent runs the prune after every insert', async () => {
    const { service, events } = setup();
    for (let i = 0; i < MAX_EVENTS_PER_USER; i += 1) {
      seedEvent(events, '1', 'enabled', i + 1);
    }

    // The insert that tips the account over the cap.
    await service.recordEvent('1', 'enabled');

    expect(events).toHaveLength(MAX_EVENTS_PER_USER);
  });

  test('a throwing prune does not fail recordEvent, and the event row is still written', async () => {
    const { strapi, service, events, eventMocks } = setup();

    // `eventQuery()` returns this same object reference on every call, so mutating its `count`
    // here reaches every `count` call `pruneEvents` makes -- without needing to actually reach
    // the cap, or to reconstruct the service against a different `strapi.db.query`.
    eventMocks.count = vi.fn(async () => {
      throw new Error('connection dropped');
    });

    await service.recordEvent('1', 'enabled');

    // The insert itself is unaffected: `recordEvent` still writes the row before `pruneEvents`
    // ever runs, and the prune failure is caught rather than propagated.
    expect(events.some((e) => String(e.userId) === '1' && e.type === 'enabled')).toBe(true);
    expect(strapi.log.error).toHaveBeenCalledWith(
      'Failed to prune admin::mfa-event rows',
      expect.any(Error)
    );
  });
});

describe('mfa service: enforcement policy', () => {
  /** `required` stands for a row in `admin::mfa-role-requirement`. */
  type Role = { id: number; required: boolean };

  const setup = (
    options: {
      stored?: unknown;
      ssoEnabled?: boolean;
      ssoLockedRoles?: Array<string | number>;
      enabled?: boolean;
    } = {}
  ) => {
    const roles = new Map<number, Role>([
      [1, { id: 1, required: false }],
      [2, { id: 2, required: true }],
    ]);
    const storeGet = vi.fn(async ({ key }: { key: string }) => {
      if (key === 'security-settings') return options.stored ?? null;
      if (key === 'auth') return { providers: { ssoLockedRoles: options.ssoLockedRoles ?? [] } };
      return null;
    });
    const fixture = buildMfaFixture({
      strapiOverrides: {
        store: vi.fn(() => ({ get: storeGet, set: vi.fn() })),
        ee: { features: { isEnabled: vi.fn(() => options.ssoEnabled ?? false) } },
        features: { future: { isEnabled: vi.fn(() => options.enabled ?? true) } },
      },
    });
    // `load(user, 'roles')` is how the resolver fetches roles when the row has none populated.
    fixture.userMocks.load = vi.fn(async (user: { id: number }, field: string) => {
      if (field !== 'roles') throw new Error(`unexpected load of ${field}`);
      const row = fixture.users.get(String(user.id)) as { roleIds?: number[] } | undefined;
      return (row?.roleIds ?? []).map((id) => ({ id: roles.get(id)!.id }));
    });
    for (const role of roles.values()) {
      if (role.required) fixture.requiredRoleIds.add(String(role.id));
    }
    const service = createMfaService(defaultDeps(fixture.strapi));
    return { ...fixture, service, roles, storeGet };
  };

  const user = (overrides: Record<string, unknown> = {}) => ({
    id: 1,
    email: 'kai@doe.com',
    password: 'hashed',
    ...overrides,
  });

  test('required mode applies to any password-holding user', async () => {
    const { service } = setup({ stored: { mfa: { mode: 'required' } } });
    await expect(service.isMfaRequiredFor(user())).resolves.toBe(true);
  });

  test('off mode requires nobody, even with a required role', async () => {
    const { service } = setup({ stored: { mfa: { mode: 'off' } } });
    await expect(service.isMfaRequiredFor(user({ roles: [{ id: 2 }] }))).resolves.toBe(false);
  });

  test('optional mode requires a user holding a flagged role and nobody else', async () => {
    const { service } = setup({ stored: { mfa: { mode: 'optional' } } });
    await expect(service.isMfaRequiredFor(user({ roles: [{ id: 2 }] }))).resolves.toBe(true);
    await expect(service.isMfaRequiredFor(user({ roles: [{ id: 1 }] }))).resolves.toBe(false);
  });

  test('roles are loaded when the row does not carry them (the login path user has none)', async () => {
    const { service, users, userMocks } = setup({ stored: { mfa: { mode: 'optional' } } });
    users.set('1', { ...users.get('1')!, roleIds: [2] });

    await expect(service.isMfaRequiredFor(user())).resolves.toBe(true);
    expect(userMocks.load).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'roles', {
      select: ['id'],
    });
  });

  test('roles are cached on the row after the first load, so the SSO check and the mode scan share one query', async () => {
    const { service, users, userMocks } = setup({
      stored: { mfa: { mode: 'optional' } },
      ssoEnabled: true,
      ssoLockedRoles: ['9'],
    });
    users.set('1', { ...users.get('1')!, roleIds: [2] });

    await expect(service.isMfaRequiredFor(user())).resolves.toBe(true);
    expect(userMocks.load).toHaveBeenCalledTimes(1);
  });

  /** The users list asks for a whole page at once: same answers as `isMfaRequiredFor`, with the
   * settings and the SSO-locked roles read once for the page rather than once per row. */
  test('requiredForUsers answers per row like isMfaRequiredFor, reading the store once each', async () => {
    const { service, storeGet } = setup({
      stored: { mfa: { mode: 'optional' } },
      ssoEnabled: true,
      ssoLockedRoles: ['9'],
    });

    await expect(
      service.requiredForUsers([
        user({ roles: [{ id: 2 }] }),
        user({ id: 2, roles: [{ id: 1 }] }),
        user({ id: 3, password: null, roles: [{ id: 2 }] }),
        user({ id: 4, roles: [{ id: 9 }] }),
      ])
    ).resolves.toEqual([true, false, false, false]);
    expect(storeGet.mock.calls.filter(([{ key }]) => key === 'security-settings')).toHaveLength(1);
    expect(storeGet.mock.calls.filter(([{ key }]) => key === 'auth')).toHaveLength(1);
  });

  test('exemptRoleIds lists the SSO-locked roles requiredForUsers exempts, and none without SSO', async () => {
    // A numeric id never matches in isExemptGiven, so it is not listed either.
    const { service } = setup({
      stored: { mfa: { mode: 'required' } },
      ssoEnabled: true,
      ssoLockedRoles: ['9', 4],
    });
    await expect(service.exemptRoleIds()).resolves.toEqual(['9']);
    await expect(
      service.requiredForUsers([user({ roles: [{ id: 9 }] }), user({ id: 2, roles: [{ id: 4 }] })])
    ).resolves.toEqual([false, true]);

    const withoutSso = setup({ stored: { mfa: { mode: 'required' } }, ssoLockedRoles: ['9'] });
    await expect(withoutSso.service.exemptRoleIds()).resolves.toEqual([]);
  });

  test('requiredForUsers requires nobody while the feature or the mode is off', async () => {
    await expect(
      setup({ stored: { mfa: { mode: 'required' } }, enabled: false }).service.requiredForUsers([
        user(),
      ])
    ).resolves.toEqual([false]);
    await expect(
      setup({ stored: { mfa: { mode: 'off' } } }).service.requiredForUsers([user()])
    ).resolves.toEqual([false]);
  });

  test('a user with no local password is exempt in every mode', async () => {
    const { service } = setup({ stored: { mfa: { mode: 'required' } } });
    await expect(service.isMfaRequiredFor(user({ password: null }))).resolves.toBe(false);
    await expect(service.isExemptFromMfa(user({ password: null }))).resolves.toBe(true);
  });

  test('an SSO-locked user is exempt under EE with SSO enabled', async () => {
    const { service } = setup({
      stored: { mfa: { mode: 'required' } },
      ssoEnabled: true,
      ssoLockedRoles: ['2'],
    });
    await expect(service.isMfaRequiredFor(user({ roles: [{ id: 2 }] }))).resolves.toBe(false);
    await expect(service.isMfaRequiredFor(user({ roles: [{ id: 1 }] }))).resolves.toBe(true);
  });

  test('a numeric ssoLockedRoles entry does not exempt -- EE itself would not lock that role either', async () => {
    const { service } = setup({
      stored: { mfa: { mode: 'required' } },
      ssoEnabled: true,
      ssoLockedRoles: [2],
    });
    await expect(service.isExemptFromMfa(user({ roles: [{ id: 2 }] }))).resolves.toBe(false);
    await expect(service.isMfaRequiredFor(user({ roles: [{ id: 2 }] }))).resolves.toBe(true);
  });

  test('ssoLockedRoles is ignored when the sso feature is off', async () => {
    const { service, storeGet } = setup({
      stored: { mfa: { mode: 'required' } },
      ssoLockedRoles: ['2'],
    });
    await expect(service.isMfaRequiredFor(user({ roles: [{ id: 2 }] }))).resolves.toBe(true);
    expect(storeGet).not.toHaveBeenCalledWith({ key: 'auth' });
  });

  test('the kill switch and the future flag both resolve to not required without reading the store', async () => {
    const flagOff = setup({ stored: { mfa: { mode: 'required' } }, enabled: false });
    await expect(flagOff.service.isMfaRequiredFor(user())).resolves.toBe(false);
    expect(flagOff.storeGet).not.toHaveBeenCalled();

    const killed = buildMfaFixture({
      mfaConfig: { enabled: false },
      strapiOverrides: { store: vi.fn() },
    });
    const service = createMfaService(defaultDeps(killed.strapi));
    await expect(service.isMfaRequiredFor(user())).resolves.toBe(false);
    expect(killed.strapi.store).not.toHaveBeenCalled();
  });

  test('a pre-read enforcement value is honoured instead of re-reading the store', async () => {
    const { service, storeGet } = setup({ stored: { mfa: { mode: 'off' } } });
    await expect(
      service.isMfaRequiredFor(user(), { mode: 'required', graceDays: 7 })
    ).resolves.toBe(true);
    expect(storeGet).not.toHaveBeenCalledWith({ key: 'security-settings' });
  });
});

describe('mfa service: stale grace stamps', () => {
  const setup = (
    options: { enabled?: boolean; killSwitchOn?: boolean; marker?: unknown; mode?: string } = {}
  ) => {
    let marker: unknown = options.marker ?? null;
    const set = vi.fn(async ({ value }: { value: unknown }) => {
      marker = value;
    });
    const get = vi.fn(async ({ key }: { key: string }) => {
      if (key === 'security-settings') return { mfa: { mode: options.mode ?? 'required' } };
      if (key === 'mfa-feature-state') return marker;
      return null;
    });
    const fixture = buildMfaFixture({
      strapiOverrides: {
        store: vi.fn(() => ({ get, set })),
        ee: { features: { isEnabled: vi.fn(() => false) } },
        features: { future: { isEnabled: vi.fn(() => options.enabled ?? true) } },
      },
      mfaConfig: options.killSwitchOn === false ? { enabled: false } : undefined,
    });
    const graced = new Date(0);
    fixture.users.set('1', { ...fixture.users.get('1')!, roles: [], mfaGraceUntil: graced });
    fixture.users.set('2', {
      ...fixture.users.get('1')!,
      id: 2,
      mfaGraceUntil: graced,
      mfaLockedAt: new Date(),
    });
    const service = createMfaService(defaultDeps(fixture.strapi));
    return { ...fixture, service, set, graced };
  };

  test('the first boot after the feature was off restarts every unlocked grace', async () => {
    // Clocks ran while the flag was off; resuming would otherwise lock everyone at once.
    const { service, users, set } = setup({ marker: { enabled: false } });

    await service.syncFeatureState();

    expect(users.get('1')!.mfaGraceUntil).toBeNull();
    expect(users.get('2')!.mfaLockedAt).not.toBeNull();
    expect(set).toHaveBeenCalledWith({ key: 'mfa-feature-state', value: { enabled: true } });
  });

  test('a boot while it stays on touches nothing', async () => {
    const { service, users, set, graced } = setup({ marker: { enabled: true } });

    await service.syncFeatureState();

    expect(users.get('1')!.mfaGraceUntil).toEqual(graced);
    expect(set).not.toHaveBeenCalled();
  });

  test('a boot with the feature off records it and leaves stamps alone', async () => {
    const { service, users, set, graced } = setup({ enabled: false, marker: { enabled: true } });

    await service.syncFeatureState();

    expect(users.get('1')!.mfaGraceUntil).toEqual(graced);
    expect(set).toHaveBeenCalledWith({ key: 'mfa-feature-state', value: { enabled: false } });
  });

  // An install that never turned the flag on must get no write at all, as before the feature
  test.each([
    ['no marker', null],
    ['a marker already saying off', { enabled: false }],
  ])('a boot with the flag off and %s writes nothing', async (_label, marker) => {
    const { service, users, set, graced, strapi } = setup({ enabled: false, marker });

    await service.syncFeatureState();

    expect(set).not.toHaveBeenCalled();
    expect(users.get('1')!.mfaGraceUntil).toEqual(graced);
    // The marker read only: no two-factor model is touched
    const uids = (strapi.db.query as Mock).mock.calls.map(([uid]) => uid);
    expect(uids.every((uid) => uid === 'strapi::core-store')).toBe(true);
  });

  test('with the flag on, the kill switch off and no marker, the off state is recorded', async () => {
    // So the boot that flips the kill switch back on knows grace clocks ran meanwhile
    const { service, set } = setup({ killSwitchOn: false });

    await service.syncFeatureState();

    expect(set).toHaveBeenCalledWith({ key: 'mfa-feature-state', value: { enabled: false } });
  });

  test('bootstrap with the feature off records the state and schedules nothing', async () => {
    const { service, strapi, set } = setup({ enabled: false, marker: { enabled: true } });
    const add = vi.fn();
    (strapi as unknown as { cron: unknown }).cron = { add };

    await service.bootstrap();

    expect(set).toHaveBeenCalledWith({ key: 'mfa-feature-state', value: { enabled: false } });
    expect(add).not.toHaveBeenCalled();
  });

  test('bootstrap with the feature on schedules the daily sweep, and a failure only warns', async () => {
    const { service, strapi } = setup({ marker: { enabled: true } });
    const add = vi.fn();
    (strapi as unknown as { cron: unknown }).cron = { add };
    (strapi.db.query as Mock).mockImplementationOnce(() => {
      throw new Error('db down');
    });

    await expect(service.bootstrap()).resolves.toBeUndefined();

    expect(add).toHaveBeenCalledWith({
      sweepExpiredMfaRows: { task: expect.any(Function), options: '0 30 3 * * *' },
    });
  });

  test('clearGraceIfStale clears the stamp of an account that was not required', async () => {
    const { service, users } = setup({ mode: 'optional' });

    await service.clearGraceIfStale({
      ...users.get('1')!,
      roles: [{ id: 5 }],
    } as never);

    expect(users.get('1')!.mfaGraceUntil).toBeNull();
  });

  test('clearGraceIfStale keeps a running window and a lock', async () => {
    const { service, users, graced } = setup({ mode: 'required' });

    await service.clearGraceIfStale({ ...users.get('1')! } as never);
    await service.clearGraceIfStale({ ...users.get('2')! } as never);

    expect(users.get('1')!.mfaGraceUntil).toEqual(graced);
    expect(users.get('2')!.mfaGraceUntil).toEqual(graced);
  });
});

describe('mfa service: enforce', () => {
  const DAY = 24 * 60 * 60 * 1000;

  const setup = (
    options: {
      stored?: unknown;
      enabled?: boolean;
      user?: Record<string, unknown>;
      hasOrigin?: boolean;
    } = {}
  ) => {
    const storeGet = vi.fn(async ({ key }: { key: string }) =>
      key === 'security-settings' ? (options.stored ?? { mfa: { mode: 'required' } }) : null
    );
    const invalidateRefreshToken = vi.fn(() => Promise.resolve());
    const sessionManager = Object.assign(
      vi.fn(() => ({ invalidateRefreshToken })),
      {
        hasOrigin: vi.fn(() => options.hasOrigin ?? true),
      }
    );
    const fixture = buildMfaFixture({
      strapiOverrides: {
        store: vi.fn(() => ({ get: storeGet, set: vi.fn() })),
        ee: { features: { isEnabled: vi.fn(() => false) } },
        features: { future: { isEnabled: vi.fn(() => options.enabled ?? true) } },
        sessionManager,
      },
    });
    fixture.users.set('1', { ...fixture.users.get('1')!, roles: [], ...options.user });
    const service = createMfaService(defaultDeps(fixture.strapi));
    return { ...fixture, service, invalidateRefreshToken, storeGet };
  };

  test('feature off: nothing touched, outcome none, even with stale stamps', async () => {
    const past = new Date(Date.now() - DAY);
    const { service, users, storeGet } = setup({ enabled: false, user: { mfaGraceUntil: past } });

    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'none' });
    expect(users.get('1')!.mfaGraceUntil).toBe(past);
    expect(storeGet).not.toHaveBeenCalled();
  });

  test('mode off: dormant, a locked user is not refused and stamps stay', async () => {
    const lockedAt = new Date(Date.now() - DAY);
    const { service, users } = setup({
      stored: { mfa: { mode: 'off' } },
      user: { mfaLockedAt: lockedAt },
    });

    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'none' });
    expect(users.get('1')!.mfaLockedAt).toBe(lockedAt);
  });

  test('not required in optional mode: stale grace and lock are cleared', async () => {
    const { service, users } = setup({
      stored: { mfa: { mode: 'optional' } },
      user: { mfaGraceUntil: new Date(), mfaLockedAt: new Date() },
    });

    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'none' });
    expect(users.get('1')!.mfaGraceUntil).toBeNull();
    expect(users.get('1')!.mfaLockedAt).toBeNull();
  });

  test('not required in optional mode, nothing stamped: none, and no UPDATE is even attempted', async () => {
    const { service, stateMocks } = setup({ stored: { mfa: { mode: 'optional' } } });

    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'none' });
    // Pins the `if (state?.graceUntil || state?.lockedAt)` guard in front of
    // `clearEnforcementStamps`: without it, every optional-mode login would fire a write, and this
    // is the one test that would catch deleting the guard -- every other "not required" case here
    // already has a stamp to clear.
    expect(stateMocks.updateMany).not.toHaveBeenCalled();
  });

  describe('an account whose only factor is a passkey', () => {
    const passkeyOnly = (passkeysEnabled: boolean) => {
      const fixture = setup({
        stored: { mfa: { mode: 'required', graceDays: 3 }, passkeys: { enabled: passkeysEnabled } },
      });
      const original = fixture.strapi.config.get.getMockImplementation()!;
      fixture.strapi.config.get.mockImplementation((path: string, defaultValue?: unknown) =>
        path === 'admin.absoluteUrl'
          ? 'https://cms.example.com/admin'
          : original(path, defaultValue)
      );
      fixture.passkeyRows.push({
        id: 1,
        userId: '1',
        credentialId: 'cred-1',
        publicKey: 'AQID',
        counter: 0,
        transports: null,
        name: 'Phone',
        lastUsedAt: null,
        createdAt: new Date(),
      });
      return fixture;
    };

    test('satisfies the requirement while passkeys are accepted', async () => {
      const { service } = passkeyOnly(true);

      await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'none' });
    });

    test('is given a grace period to set up an app once passkeys are turned off', async () => {
      const { service, passkeyRows } = passkeyOnly(false);

      await expect(service.enforce({ id: 1 })).resolves.toMatchObject({ outcome: 'grace' });
      // Still enrolled, so the login still challenges; the passkey is kept
      await expect(service.isEnrolled('1')).resolves.toBe(true);
      expect(passkeyRows).toHaveLength(1);
    });
  });

  test('enrolled: nothing, whatever is stamped', async () => {
    const { service, users } = setup({
      user: { mfaSecret: 'enc:x', mfaEnabledAt: new Date(), mfaGraceUntil: new Date(0) },
    });

    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'none' });
    expect(users.get('1')!.mfaGraceUntil).toEqual(new Date(0));
  });

  test('required, first session: stamps grace of graceDays, records grace_started, issues', async () => {
    const { service, users, events } = setup({
      stored: { mfa: { mode: 'required', graceDays: 3 } },
    });
    const before = Date.now();

    const result = await service.enforce({ id: 1 });

    expect(result.outcome).toBe('grace');
    const graceUntil = (result as { graceUntil: Date }).graceUntil.getTime();
    expect(graceUntil).toBeGreaterThanOrEqual(before + 3 * DAY);
    expect(graceUntil).toBeLessThan(before + 3 * DAY + 5_000);
    expect(users.get('1')!.mfaGraceUntil).toEqual(new Date(graceUntil));
    expect(events).toEqual([
      expect.objectContaining({
        userId: 1,
        type: 'grace_started',
        metadata: { graceUntil: new Date(graceUntil).toISOString() },
      }),
    ]);
  });

  test('required, grace running: issues with the existing deadline and stamps nothing new', async () => {
    const graceUntil = new Date(Date.now() + DAY);
    const { service, events } = setup({ user: { mfaGraceUntil: graceUntil } });

    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'grace', graceUntil });
    expect(events).toHaveLength(0);
  });

  test('required, grace expired: locks, invalidates every session, records locked, emits, refuses', async () => {
    const graceUntil = new Date(Date.now() - 1000);
    const { service, users, events, invalidateRefreshToken, strapi } = setup({
      user: { mfaGraceUntil: graceUntil },
    });

    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'refused' });

    expect(users.get('1')!.mfaLockedAt).toBeInstanceOf(Date);
    expect(invalidateRefreshToken).toHaveBeenCalledWith('1');
    expect(events).toEqual([
      expect.objectContaining({
        type: 'locked',
        metadata: { graceUntil: graceUntil.toISOString() },
      }),
    ]);
    expect((strapi as any).eventHub.emit).toHaveBeenCalledWith('admin.mfa.locked', { userId: '1' });
  });

  test('required, grace expired, admin session origin unregistered: still locks, warns instead of invalidating', async () => {
    const graceUntil = new Date(Date.now() - 1000);
    const { service, users, invalidateRefreshToken, strapi } = setup({
      user: { mfaGraceUntil: graceUntil },
      hasOrigin: false,
    });

    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'refused' });

    expect(users.get('1')!.mfaLockedAt).toBeInstanceOf(Date);
    expect(invalidateRefreshToken).not.toHaveBeenCalled();
    expect((strapi as any).log.warn).toHaveBeenCalledWith(expect.stringContaining('admin user 1'));
  });

  test('required, already locked: refused, no second lock event, no second invalidation', async () => {
    const { service, events, invalidateRefreshToken } = setup({
      user: { mfaGraceUntil: new Date(Date.now() - DAY), mfaLockedAt: new Date(Date.now() - DAY) },
    });

    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'refused' });
    expect(events).toHaveLength(0);
    expect(invalidateRefreshToken).not.toHaveBeenCalled();
  });

  test('a missing row is refused', async () => {
    const { service } = setup();
    await expect(service.enforce({ id: 999 })).resolves.toEqual({ outcome: 'refused' });
  });

  test('two concurrent first sessions stamp one grace and record one grace_started', async () => {
    const { service, events } = setup();

    const results = await Promise.all([service.enforce({ id: 1 }), service.enforce({ id: 1 })]);

    expect(results.map((r) => r.outcome)).toEqual(['grace', 'grace']);
    expect(events.filter((e) => e.type === 'grace_started')).toHaveLength(1);
  });

  test('a lock that loses the race to an unlock does not record locked', async () => {
    const { service, users, events, stateMocks } = setup({
      user: { mfaGraceUntil: new Date(Date.now() - 1000) },
    });
    // Simulate an administrator unlocking between the read and the conditional lock: the
    // precondition (`graceUntil <= now`) no longer holds at statement time.
    const realUpdateMany = stateMocks.updateMany;
    stateMocks.updateMany = vi.fn(async (args: any) => {
      users.get('1')!.mfaGraceUntil = null;
      return realUpdateMany(args);
    });

    const result = await service.enforce({ id: 1 });

    expect(events.filter((e) => e.type === 'locked')).toHaveLength(0);
    expect(users.get('1')!.mfaLockedAt).toBeNull();
    // The re-read sees a required, unenrolled user with no grace: a fresh window starts.
    expect(result.outcome).toBe('grace');
  });

  test('two lost races in a row on a required user with no grace fail closed rather than loop', async () => {
    const { service, stateMocks, strapi } = setup();
    stateMocks.updateMany = vi.fn(async () => ({ count: 0 }));

    await expect(service.enforce({ id: 1 })).resolves.toEqual({ outcome: 'refused' });
    expect(stateMocks.updateMany).toHaveBeenCalledTimes(2);
    // The retry itself is silent; only giving up after it warns, and only once.
    expect((strapi as any).log.warn).toHaveBeenCalledTimes(1);
    expect((strapi as any).log.warn).toHaveBeenCalledWith(expect.stringContaining('admin user 1'));
  });

  describe('unlock', () => {
    test('clears both stamps in one conditional update, records unlocked, emits with byUserId', async () => {
      const { service, users, events, strapi } = setup({
        user: { mfaGraceUntil: new Date(0), mfaLockedAt: new Date() },
      });

      await expect(service.unlock('1', { byUserId: '9' })).resolves.toBe(true);

      expect(users.get('1')!.mfaLockedAt).toBeNull();
      expect(users.get('1')!.mfaGraceUntil).toBeNull();
      expect(events).toEqual([
        expect.objectContaining({ type: 'unlocked', metadata: { byUserId: '9' } }),
      ]);
      expect((strapi as any).eventHub.emit).toHaveBeenCalledWith('admin.mfa.unlocked', {
        userId: '1',
        byUserId: '9',
      });
    });

    test('a user who is not locked is left alone and reported as such', async () => {
      const { service, events } = setup({ user: { mfaGraceUntil: new Date() } });

      await expect(service.unlock('1', { byUserId: '9' })).resolves.toBe(false);
      expect(events).toHaveLength(0);
    });

    test('the CLI marks its unlock with via: cli and no byUserId', async () => {
      const { service, events } = setup({ user: { mfaLockedAt: new Date() } });

      await service.unlock('1', { via: 'cli' });

      expect(events[0].metadata).toEqual({ via: 'cli' });
    });
  });

  // What an admin API token's authentication asks about its owner
  describe('isLocked', () => {
    test('is true for a locked account and false once it is unlocked', async () => {
      const { service } = setup({ user: { mfaGraceUntil: new Date(0), mfaLockedAt: new Date() } });

      await expect(service.isLocked(1)).resolves.toBe(true);
      await service.unlock('1', { byUserId: '9' });
      await expect(service.isLocked(1)).resolves.toBe(false);
    });

    test('is false for an account in its grace period', async () => {
      const { service } = setup({ user: { mfaGraceUntil: new Date(Date.now() + 60_000) } });

      await expect(service.isLocked(1)).resolves.toBe(false);
    });

    // As password login decides it: a stored lock that login would not enforce does not count
    test('is false while enforcement is off, the lock left in place', async () => {
      const { service, users } = setup({
        stored: { mfa: { mode: 'off' } },
        user: { mfaLockedAt: new Date() },
      });

      await expect(service.isLocked(1)).resolves.toBe(false);
      expect(users.get('1')!.mfaLockedAt).not.toBeNull();
    });

    test('is false for an account no longer required, without clearing the lock', async () => {
      const { service, users } = setup({
        stored: { mfa: { mode: 'optional' } },
        user: { mfaLockedAt: new Date() },
      });

      await expect(service.isLocked(1)).resolves.toBe(false);
      expect(users.get('1')!.mfaLockedAt).not.toBeNull();
    });

    test('is false for a locked account that has since set up a usable factor', async () => {
      const { service } = setup({
        user: { mfaLockedAt: new Date(), mfaSecret: 'enc:SECRET', mfaEnabledAt: new Date() },
      });

      await expect(service.isLocked(1)).resolves.toBe(false);
    });

    test('is false without a query while the future flag is off', async () => {
      const { strapi, stateMocks } = buildStrapi({
        features: { future: { isEnabled: vi.fn(() => false) } },
      });
      const service = createMfaService(defaultDeps(strapi));

      await expect(service.isLocked(1)).resolves.toBe(false);
      expect(stateMocks.findOne).not.toHaveBeenCalled();
    });
  });

  // What registering from an invitation checks before it saves anything
  describe('wouldRefuseSession', () => {
    test('counts an expired grace period only when asked to, and writes nothing', async () => {
      const { service, users } = setup({ user: { mfaGraceUntil: new Date(0) } });

      await expect(service.wouldRefuseSession(1)).resolves.toBe(false);
      await expect(service.wouldRefuseSession(1, { countExpiredGrace: true })).resolves.toBe(true);
      expect(users.get('1')!.mfaLockedAt).toBeFalsy();
    });

    test('does not count a grace period that is still running', async () => {
      const { service } = setup({ user: { mfaGraceUntil: new Date(Date.now() + 60_000) } });

      await expect(service.wouldRefuseSession(1, { countExpiredGrace: true })).resolves.toBe(false);
    });

    test('judges an account with no local password as required when asked to', async () => {
      const { service, users } = setup({ user: { password: null, mfaLockedAt: new Date() } });

      await expect(service.wouldRefuseSession(1)).resolves.toBe(false);
      await expect(service.wouldRefuseSession(1, { assumeLocalPassword: true })).resolves.toBe(
        true
      );
      expect(users.get('1')!.mfaLockedAt).not.toBeNull();
    });
  });

  // `disable` records a notice, so it must not delete the notice rows. Deleting the *user* is
  // the one caller that wants them gone: left behind they outlive the account, keyed to a
  // `userId` that no longer resolves and carrying the device names parsed from that person's
  // user agents.
  describe('purgeUser', () => {
    test('clears the security notices, unlike disable', async () => {
      const { service, events } = setup({
        user: { mfaEnabledAt: new Date(), mfaSecret: 'enc:SECRET' },
      });

      await service.recordEvent('1', 'device_trusted', { deviceName: 'Kai MacBook' });
      expect(events.length).toBeGreaterThan(0);

      await service.purgeUser('1');

      expect(events).toHaveLength(0);
    });

    // Writing to the row about to be deleted bumps `updatedAt`, which changes the row the delete
    // response echoes back. `admin-user`'s API suite compares that response against the user it
    // captured beforehand.
    test('deletes the two-factor rows and does not write to the user row it is about to have deleted', async () => {
      const { service, users, userMocks, totpRows, stateRows } = setup({
        user: { mfaEnabledAt: new Date(), mfaSecret: 'enc:SECRET', mfaGraceUntil: new Date() },
      });

      await service.purgeUser('1');

      expect(users.get('1')!.mfaSecret).toBeNull();
      expect(totpRows).toHaveLength(0);
      expect(stateRows).toHaveLength(0);
      expect(userMocks.update).not.toHaveBeenCalled();
      expect(userMocks.updateMany).not.toHaveBeenCalled();
    });

    test('disable on its own leaves the notices in place', async () => {
      const { service, events } = setup({ user: { mfaEnabledAt: new Date() } });

      await service.recordEvent('1', 'device_trusted', { deviceName: 'Kai MacBook' });
      await service.disable('1');

      expect(events.some((e) => e.type === 'device_trusted')).toBe(true);
    });
  });

  // The recovery path for a user who lost their authenticator and spent their recovery codes.
  // Shared by `POST /mfa/users/:id/reset` and `admin:reset-user-mfa`, which is the point: the
  // panel and the CLI must not drift into doing different amounts of work.
  describe('resetUser', () => {
    test('strips the factor, evicts sessions, records and notifies, attributed to the actor', async () => {
      const { service, users, events, strapi } = setup({
        user: { mfaEnabledAt: new Date(), mfaSecret: 'enc:SECRET' },
      });

      await service.resetUser('1', { byUserId: '9' });

      expect(users.get('1')!.mfaSecret).toBeNull();
      expect(users.get('1')!.mfaEnabledAt).toBeNull();
      expect(events).toEqual([
        expect.objectContaining({ type: 'reset', metadata: { byUserId: '9' } }),
      ]);
      expect((strapi as any).eventHub.emit).toHaveBeenCalledWith('admin.mfa.reset', {
        userId: '1',
        byUserId: '9',
      });
    });

    // Ordering is the security property: if the reset is being done because the account is
    // suspected compromised, a failing event write must not leave the attacker's session alive.
    test('evicts sessions before recording the event', async () => {
      const { service, strapi } = setup({ user: { mfaEnabledAt: new Date() } });
      const invalidate = (strapi as any).sessionManager('admin').invalidateRefreshToken;
      const create = (strapi as any).db.query('admin::mfa-event').create;

      await service.resetUser('1', { byUserId: '9' });

      expect(invalidate).toHaveBeenCalledWith('1');
      expect(invalidate.mock.invocationCallOrder[0]).toBeLessThan(
        create.mock.invocationCallOrder[0]
      );
    });

    // The HTTP route awaits `resetUser`, so a slow or hung mail provider must not hold the
    // response open. The notice stays tracked for `settlePendingNotices`.
    test('resolves without waiting for the notice email, which stays pending', async () => {
      let releaseEmail: (() => void) | undefined;
      const sendTemplatedEmail = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            releaseEmail = resolve;
          })
      );
      const { service, strapi } = setup({
        user: { mfaEnabledAt: new Date(), email: 'kai@doe.com' },
      });
      (strapi as any).plugin = vi.fn(() => ({ service: vi.fn(() => ({ sendTemplatedEmail })) }));

      await service.resetUser('1', { byUserId: '9' });
      await vi.waitFor(() => expect(sendTemplatedEmail).toHaveBeenCalled());

      let settled = false;
      const settling = service.settlePendingNotices().then(() => {
        settled = true;
      });
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      expect(settled).toBe(false);

      releaseEmail!();
      await settling;
      expect(settled).toBe(true);
    });

    test('the CLI marks its reset with via: cli and no byUserId', async () => {
      const { service, events } = setup({ user: { mfaEnabledAt: new Date() } });

      await service.resetUser('1', { via: 'cli' });

      expect(events[0].metadata).toEqual({ via: 'cli' });
    });

    // 204-for-everyone at the controller rests on this: an account with nothing to strip is a
    // no-op that still lands the audit trail, not an error.
    test('an unenrolled account is a no-op that still records the reset', async () => {
      const { service, users, events } = setup();

      await expect(service.resetUser('1', { byUserId: '9' })).resolves.toBeUndefined();

      expect(users.get('1')!.mfaSecret).toBeNull();
      expect(events).toEqual([expect.objectContaining({ type: 'reset' })]);
    });
  });
});

describe('mfa service: trusted devices', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const CHROME_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 13_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

  /**
   * `stored` is the live store document: a test mutates `stored.trustedDevices.days` (or
   * `.enabled`) mid-flight to change policy, the way an officer's save would.
   */
  const setup = (trusted: Partial<{ enabled: boolean; days: number }> = {}) => {
    const stored = { trustedDevices: { enabled: true, days: 30, ...trusted } };
    const fixture = buildMfaFixture({
      strapiOverrides: {
        store: vi.fn(() => ({ get: vi.fn(async () => stored), set: vi.fn() })),
      },
    });
    fixture.users.set('2', { id: 2, email: 'other@doe.com', password: 'hashed-2' });
    const service = createMfaService(defaultDeps(fixture.strapi));
    return { ...fixture, service, stored };
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('password binding', () => {
    test('a trust records a keyed digest of the password hash it was granted under, never the hash', async () => {
      const { service, trustedRows } = setup();

      await service.trustDevice('1', {});

      expect(trustedRows[0].passwordBinding).toBe(passwordBindingOf(AUTH_SECRET, 'hashed'));
      expect(trustedRows[0].passwordBinding).toBe(
        createHmac('sha256', AUTH_SECRET)
          .update('strapi:admin:mfa:trusted-device:password-binding\0')
          .update('hashed')
          .digest('hex')
      );
      expect(trustedRows[0].passwordBinding).not.toContain('hashed');
      // Not the plain digest anyone holding the password hash could compute without the secret
      expect(trustedRows[0].passwordBinding).not.toBe(
        createHash('sha256').update('hashed').digest('hex')
      );
    });

    test('the binding depends on the secret', () => {
      expect(passwordBindingOf('one-secret', 'hashed')).not.toBe(
        passwordBindingOf('another-secret', 'hashed')
      );
    });

    test('a trust bound by the earlier unkeyed digest stops matching: refused and deleted, no error', async () => {
      const { service, trustedRows, strapi } = setup();
      const { token } = (await service.trustDevice('1', {}))!;
      trustedRows[0].passwordBinding = createHash('sha256').update('hashed').digest('hex');

      await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(false);
      expect(trustedRows).toHaveLength(0);
      expect(strapi.eventHub.emit).not.toHaveBeenCalledWith(
        'admin.mfa.trusted.device.used',
        expect.anything()
      );

      // The user may trust the device again, under the keyed binding
      const again = await service.trustDevice('1', {});
      expect(again).not.toBeNull();
      await expect(service.consumeTrustedDevice('1', again!.token)).resolves.toBe(true);
    });

    test('a rotated admin.auth.secret ends every trust', async () => {
      const { service, trustedRows, strapi } = setup();
      const { token } = (await service.trustDevice('1', {}))!;
      const original = strapi.config.get.getMockImplementation()!;
      strapi.config.get.mockImplementation((path: string, defaultValue?: unknown) =>
        path === 'admin.auth.secret' ? 'rotated-secret' : original(path, defaultValue)
      );

      await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(false);
      expect(trustedRows).toHaveLength(0);
    });

    test('without admin.auth.secret no trust is granted', async () => {
      const { service, trustedRows, strapi } = setup();
      const original = strapi.config.get.getMockImplementation()!;
      strapi.config.get.mockImplementation((path: string, defaultValue?: unknown) =>
        path === 'admin.auth.secret' ? undefined : original(path, defaultValue)
      );

      await expect(service.trustDevice('1', {})).resolves.toBeNull();
      expect(trustedRows).toHaveLength(0);
    });

    test('a password change since the grant refuses the trust and deletes it', async () => {
      // Whatever changed the password: with the future flag off no lifecycle revokes the trust
      const { service, trustedRows, users, strapi } = setup();
      const { token } = (await service.trustDevice('1', {}))!;
      users.get('1')!.password = 'a-new-hash';

      await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(false);
      expect(trustedRows).toHaveLength(0);
      expect(strapi.eventHub.emit).not.toHaveBeenCalledWith(
        'admin.mfa.trusted.device.used',
        expect.anything()
      );
    });

    test('a trust with no binding is refused', async () => {
      const { service, trustedRows } = setup();
      const { token } = (await service.trustDevice('1', {}))!;
      trustedRows[0].passwordBinding = null;

      await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(false);
      expect(trustedRows).toHaveLength(0);
    });

    test('an unchanged password keeps the trust usable', async () => {
      const { service } = setup();
      const { token } = (await service.trustDevice('1', {}))!;

      await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(true);
    });

    test('a user that does not exist is granted no trust', async () => {
      const { service, trustedRows } = setup();

      await expect(service.trustDevice('404', {})).resolves.toBeNull();
      expect(trustedRows).toHaveLength(0);
    });
  });

  test('trustDevice stores only a hash, with the label and an absolute expiry, and returns the token once', async () => {
    const { service, trustedRows, events, strapi } = setup();
    const before = Date.now();

    const granted = await service.trustDevice('1', { deviceId: 'dev-1', userAgent: CHROME_UA });

    expect(granted).not.toBeNull();
    expect(granted!.token).toMatch(/^[0-9a-f]{64}$/);
    expect(trustedRows).toHaveLength(1);
    const [row] = trustedRows;
    expect(row.userId).toBe(1);
    expect(row.tokenHash).not.toBe(granted!.token);
    expect(row.tokenHash).toBe(hashTrustToken(granted!.token));
    expect(row.deviceId).toBe('dev-1');
    expect(row.deviceName).toBe(getDeviceName(CHROME_UA));
    expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 30 * DAY);
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 30 * DAY);
    expect(granted!.expiresAt).toEqual(row.expiresAt);
    expect(row.lastUsedAt).toBeNull();

    const event = events.find((e) => e.type === 'device_trusted');
    expect(event).toMatchObject({
      userId: 1,
      metadata: { days: 30, deviceName: row.deviceName },
    });
    expect(JSON.stringify(events)).not.toContain(granted!.token);
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.device.trusted', { userId: '1' });
  });

  test('a granted token is honoured for its owner, stamps lastUsedAt and emits the audit event only', async () => {
    const { service, trustedRows, events, strapi } = setup();
    const { token } = (await service.trustDevice('1', {}))!;

    await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(true);

    expect(trustedRows[0].lastUsedAt).toBeInstanceOf(Date);
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.trusted.device.used', {
      userId: '1',
    });
    expect(events.filter((e) => e.type === 'trusted_device_used')).toHaveLength(0);
  });

  test("another user's token, or an unknown one, is refused and nothing is stamped or deleted", async () => {
    const { service, trustedRows } = setup();
    const { token } = (await service.trustDevice('1', {}))!;

    await expect(service.consumeTrustedDevice('2', token)).resolves.toBe(false);
    await expect(service.consumeTrustedDevice('1', 'not-a-token')).resolves.toBe(false);

    expect(trustedRows).toHaveLength(1);
    expect(trustedRows[0].lastUsedAt).toBeNull();
  });

  test('a token whose row a concurrent revoke deleted after the read is refused, with no notice', async () => {
    const { service, trustedRows, trustedMocks, strapi } = setup();
    const { token } = (await service.trustDevice('1', {}))!;
    vi.mocked(strapi.eventHub.emit).mockClear();

    // The revoke lands between the read and the stamp.
    const realFindOne = trustedMocks.findOne.getMockImplementation()!;
    trustedMocks.findOne.mockImplementationOnce(async (args: any) => {
      const row = await realFindOne(args);
      trustedRows.splice(0, trustedRows.length);
      return row;
    });

    await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(false);
    expect(strapi.eventHub.emit).not.toHaveBeenCalledWith('admin.mfa.trusted.device.used', {
      userId: '1',
    });
  });

  test('a token past its stored expiry is refused and its row deleted by that read', async () => {
    const now = Date.now();
    vi.useFakeTimers({ now });
    const { service, trustedRows } = setup({ days: 1 });
    const { token } = (await service.trustDevice('1', {}))!;

    vi.setSystemTime(now + 2 * DAY);

    await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(false);
    expect(trustedRows).toHaveLength(0);
  });

  test('lowering days cuts an existing trust at once, deletes it on read, and a later raise cannot revive it', async () => {
    const now = Date.now();
    vi.useFakeTimers({ now });
    const { service, trustedRows, stored } = setup({ days: 30 });
    const { token } = (await service.trustDevice('1', {}))!;

    vi.setSystemTime(now + 8 * DAY);
    await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(true);

    stored.trustedDevices.days = 7;
    await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(false);
    expect(trustedRows).toHaveLength(0);

    stored.trustedDevices.days = 30;
    await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(false);
  });

  test('raising days never extends a trust granted under a shorter promise', async () => {
    const now = Date.now();
    vi.useFakeTimers({ now });
    const { service, stored } = setup({ days: 7 });
    const { token } = (await service.trustDevice('1', {}))!;

    stored.trustedDevices.days = 30;
    vi.setSystemTime(now + 8 * DAY);

    await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(false);
  });

  test('with the setting off, trustDevice grants nothing and consume refuses an existing token', async () => {
    const { service, trustedRows, stored } = setup();
    const { token } = (await service.trustDevice('1', {}))!;

    stored.trustedDevices.enabled = false;

    await expect(service.trustDevice('1', {})).resolves.toBeNull();
    await expect(service.consumeTrustedDevice('1', token)).resolves.toBe(false);
    expect(trustedRows).toHaveLength(1);
  });

  test('the eleventh grant evicts the oldest', async () => {
    const now = Date.now();
    vi.useFakeTimers({ now });
    const { service, trustedRows } = setup();
    const tokens: string[] = [];
    for (let i = 0; i <= MAX_TRUSTED_DEVICES_PER_USER; i += 1) {
      vi.setSystemTime(now + i * 1000);
      tokens.push((await service.trustDevice('1', {}))!.token);
    }

    expect(trustedRows).toHaveLength(MAX_TRUSTED_DEVICES_PER_USER);
    await expect(service.consumeTrustedDevice('1', tokens[0])).resolves.toBe(false);
    await expect(service.consumeTrustedDevice('1', tokens[1])).resolves.toBe(true);
    await expect(
      service.consumeTrustedDevice('1', tokens[MAX_TRUSTED_DEVICES_PER_USER])
    ).resolves.toBe(true);
  });

  test('listTrustedDevices hides the hash, marks the presented token current and sorts it first', async () => {
    const now = Date.now();
    vi.useFakeTimers({ now });
    const { service } = setup();
    const first = (await service.trustDevice('1', {}))!;
    vi.setSystemTime(now + 1000);
    await service.trustDevice('1', {});
    await service.trustDevice('2', {});

    const list = await service.listTrustedDevices('1', first.token);

    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({
      id: expect.any(String),
      deviceName: null,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 30 * DAY).toISOString(),
      lastUsedAt: null,
      current: true,
    });
    expect(list[1].current).toBe(false);
    expect(JSON.stringify(list)).not.toContain(hashTrustToken(first.token));
    expect(JSON.stringify(list)).not.toContain(first.token);

    const anonymous = await service.listTrustedDevices('1');
    expect(anonymous.every((device) => device.current === false)).toBe(true);
  });

  test('listTrustedDevices reports the effective expiry and prunes dead rows', async () => {
    const now = Date.now();
    vi.useFakeTimers({ now });
    const { service, trustedRows, stored } = setup({ days: 30 });
    await service.trustDevice('1', {});
    vi.setSystemTime(now + 10 * DAY);
    await service.trustDevice('1', {});
    stored.trustedDevices.days = 12;

    const list = await service.listTrustedDevices('1');

    expect(list.map((device) => device.expiresAt)).toEqual([
      new Date(now + 10 * DAY + 12 * DAY).toISOString(),
      new Date(now + 12 * DAY).toISOString(),
    ]);

    stored.trustedDevices.days = 7;
    const pruned = await service.listTrustedDevices('1');
    expect(pruned).toHaveLength(1);
    expect(trustedRows).toHaveLength(1);
  });

  test("revokeTrustedDevice deletes only the caller's row and reports whether it was the presented one", async () => {
    const { service, trustedRows, events } = setup();
    const mine = (await service.trustDevice('1', {}))!;
    const other = (await service.trustDevice('1', {}))!;
    await service.trustDevice('2', {});
    const idOf = (token: string) =>
      String(trustedRows.find((r) => r.tokenHash === hashTrustToken(token))!.id);
    const theirsId = String(trustedRows.find((r) => String(r.userId) === '2')!.id);

    await expect(service.revokeTrustedDevice('1', theirsId, mine.token)).resolves.toEqual({
      revoked: false,
      current: false,
    });
    expect(trustedRows).toHaveLength(3);

    await expect(service.revokeTrustedDevice('1', idOf(mine.token), other.token)).resolves.toEqual({
      revoked: true,
      current: false,
    });
    await expect(service.revokeTrustedDevice('1', idOf(other.token), other.token)).resolves.toEqual(
      { revoked: true, current: true }
    );
    expect(trustedRows.map((r) => String(r.userId))).toEqual(['2']);
    expect(events.filter((e) => e.type === 'device_trust_revoked')).toHaveLength(2);
  });

  test('revokeAllTrustedDevices deletes every row of the user, records the count and names the administrator', async () => {
    const { service, trustedRows, events, strapi } = setup();
    await service.trustDevice('1', {});
    await service.trustDevice('1', {});
    await service.trustDevice('2', {});

    await expect(service.revokeAllTrustedDevices('1', { byUserId: '9' })).resolves.toBe(2);

    expect(trustedRows.map((r) => String(r.userId))).toEqual(['2']);
    expect(events.find((e) => e.type === 'device_trust_revoked')).toMatchObject({
      userId: 1,
      metadata: { count: 2, byUserId: '9' },
    });
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.device.trust.revoked', {
      userId: '1',
      count: 2,
      byUserId: '9',
    });

    await expect(service.revokeAllTrustedDevices('1')).resolves.toBe(0);
    expect(events.filter((e) => e.type === 'device_trust_revoked')).toHaveLength(1);
  });

  test('clearTrustedDevices and clearAllTrustedDevices delete silently', async () => {
    const { service, trustedRows, events } = setup();
    await service.trustDevice('1', {});
    await service.trustDevice('2', {});
    const before = events.length;

    await expect(service.clearTrustedDevices('1')).resolves.toBe(1);
    await expect(service.clearAllTrustedDevices()).resolves.toBe(1);

    expect(trustedRows).toHaveLength(0);
    expect(events).toHaveLength(before);
  });

  test('sweepExpiredTrustedDevices deletes rows past their stored expiry only', async () => {
    const now = Date.now();
    vi.useFakeTimers({ now });
    const { service, trustedRows, stored } = setup({ days: 1 });
    await service.trustDevice('1', {});
    stored.trustedDevices.days = 30;
    vi.setSystemTime(now + 1000);
    await service.trustDevice('1', {});
    vi.setSystemTime(now + 2 * DAY);

    await expect(service.sweepExpiredTrustedDevices()).resolves.toBe(1);
    expect(trustedRows).toHaveLength(1);
  });

  test('trustedDeviceSettings exposes the live policy', async () => {
    const { service, stored } = setup({ days: 14 });

    await expect(service.trustedDeviceSettings()).resolves.toEqual({ enabled: true, days: 14 });
    stored.trustedDevices.enabled = false;
    await expect(service.trustedDeviceSettings()).resolves.toEqual({ enabled: false, days: 14 });
  });
});

describe('mfa service: passkey registration', () => {
  const ADMIN_URL = 'https://cms.example.com/admin';

  /**
   * `stored` is the live store document: a test mutates `stored.passkeys.enabled` mid-flight the
   * way an officer's save would. `adminUrl` is what `resolveWebauthnRp` derives from, so a test
   * can hand it the broken production default (`http://0.0.0.0:1337/admin`) and see the refusal.
   *
   * `enrolled` defaults to `true`: the registration pair's enrolment invariant lives in the
   * service itself, so every test in this block that expects to reach *past* that guard needs the
   * fixture user to already hold an active TOTP factor -- the guard only checks that it has a
   * secret, never decrypts it, so a placeholder is enough. Only the
   * tests that are specifically about the new guard pass `enrolled: false`.
   */
  const setup = ({
    enabled = true,
    adminUrl = ADMIN_URL,
    enrolled = true,
  }: {
    enabled?: boolean;
    adminUrl?: string;
    enrolled?: boolean;
  } = {}) => {
    const stored = { passkeys: { enabled } };
    const fixture = buildMfaFixture({
      strapiOverrides: {
        store: vi.fn(() => ({ get: vi.fn(async () => stored), set: vi.fn() })),
        config: {
          get: vi.fn((key: string, defaultValue?: unknown) => {
            if (key === 'admin.auth.mfa') return { enabled: true };
            if (key === 'admin.absoluteUrl') return adminUrl;
            return defaultValue;
          }),
        },
      },
    });
    if (enrolled) {
      const user = fixture.users.get('1')!;
      user.mfaSecret = 'enc:seed-secret';
      user.mfaEnabledAt = new Date();
    }
    const service = createMfaService(defaultDeps(fixture.strapi));
    return { ...fixture, service, stored };
  };

  /** A registration response carrying the challenge the browser really signed. */
  const registrationFor = (challenge: string, credentialId = 'cred-1') => ({
    id: credentialId,
    rawId: credentialId,
    type: 'public-key' as const,
    clientExtensionResults: {},
    response: {
      clientDataJSON: isoBase64URL.fromBuffer(
        new Uint8Array(
          Buffer.from(
            JSON.stringify({
              type: 'webauthn.create',
              challenge,
              origin: 'https://cms.example.com',
            }),
            'utf8'
          )
        )
      ),
      attestationObject: 'not-parsed-here',
    },
  });

  const verified = (overrides: Record<string, unknown> = {}) => ({
    verified: true,
    registrationInfo: {
      aaguid: 'adce0002-35bc-c60a-648b-0b25f1f05503',
      credentialDeviceType: 'multiDevice',
      credentialBackedUp: true,
      credential: {
        id: 'cred-1',
        publicKey: new Uint8Array([1, 2, 3, 4]),
        counter: 0,
        transports: ['internal', 'hybrid'],
        ...overrides,
      },
    },
  });

  // `id` is offset by how many rows the fixture already holds, not restarted at 100 per call: two
  // calls seeding two different users must not hand out the same id, which is exactly what
  // `deletePasskey`'s owner-scoping test below needs two genuinely distinct rows to prove.
  const seedPasskeys = (rows: PasskeyRowFixture[], userId: string, count: number) => {
    const base = rows.length;
    for (let i = 0; i < count; i += 1) {
      rows.push({
        id: 100 + base + i,
        userId,
        credentialId: `seed-${i}`,
        publicKey: 'AQID',
        counter: 0,
        transports: null,
        name: `Seeded ${i}`,
        lastUsedAt: null,
        createdAt: new Date(Date.now() - (count - i) * 1000),
      });
    }
  };

  beforeEach(() => {
    vi.mocked(verifyRegistrationResponse).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // `controllers/mfa.ts`'s `assertPasskeyRegistrationAllowed` enforces both invariants too, so
  // these tests call the SERVICE directly -- the same surface `strapi.service('admin::mfa')`
  // exposes to any other caller -- to prove the guard holds there as well, not only when the
  // request happens to arrive through the controller.
  describe('the registration pair enforces its own invariants, not only through the controller', () => {
    test('options refuses at the service layer when the policy is off', async () => {
      const { service } = setup({ enabled: false });

      await expect(service.passkeyRegistrationOptions('1')).rejects.toThrow(
        'Passkeys are disabled'
      );
    });

    test('options refuses at the service layer for a caller with no factor: a passkey is never the first one', async () => {
      const { service } = setup({ enrolled: false });

      await expect(service.passkeyRegistrationOptions('1')).rejects.toThrow(
        'Set up two-factor authentication before adding a passkey.'
      );
    });

    test('options accepts a caller whose only factor is a passkey', async () => {
      const { service, passkeyRows } = setup({ enrolled: false });
      seedPasskeys(passkeyRows, '1', 1);

      await expect(service.passkeyRegistrationOptions('1')).resolves.toMatchObject({
        rp: { id: 'cms.example.com' },
      });
    });

    test('register refuses at the service layer when the policy is off', async () => {
      const { service } = setup({ enabled: false });

      await expect(
        service.registerPasskey('1', 'Nope', registrationFor('whatever-challenge') as never)
      ).rejects.toThrow('Passkeys are disabled');
    });

    test('register refuses at the service layer for a caller with no factor: a passkey is never the first one', async () => {
      const { service } = setup({ enrolled: false });

      await expect(
        service.registerPasskey('1', 'Nope', registrationFor('whatever-challenge') as never)
      ).rejects.toThrow('Set up two-factor authentication before adding a passkey.');
    });
  });

  // `passkeysConfigured` is the boolean wrapper both `passkeysUsable` (`/mfa/me`) and
  // `challengeFactors` (the challenge response) compose with the organisation policy, so a deployment whose
  // `admin.absoluteUrl` cannot resolve to an RP (the default production shape) stops advertising a
  // passkey entry point that could never work -- without ever 500ing on account of asking.
  describe('passkeysConfigured swallows an RP refusal into a boolean', () => {
    // `resolveWebauthnRp`'s refusal logs through `warnOnce`, deliberately once-per-key-per-process
    // (`security-settings.ts`), and this describe block is the only place in the registration
    // suite that deliberately triggers a refusal outside the dedicated "rp cannot be resolved"
    // test below -- reset before and after each test here so neither steals the other's one log
    // call, exactly as `mfa-passkeys-rp.vitest.test.ts` and the passkey-login describe below do.
    beforeEach(() => {
      resetSecuritySettingsWarnings();
    });
    afterEach(() => {
      resetSecuritySettingsWarnings();
    });

    test('true when the RP resolves', async () => {
      const { service } = setup();

      expect(service.passkeysConfigured()).toBe(true);
    });

    test('false, not a throw, when the RP cannot be resolved', async () => {
      const { service, strapi } = setup({ adminUrl: 'http://0.0.0.0:1337/admin' });

      expect(() => service.passkeysConfigured()).not.toThrow();
      expect(service.passkeysConfigured()).toBe(false);
      // The cause is still logged where the refusal actually happens; the wrapper only swallows
      // it from the caller's point of view.
      expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('IP literal'));
    });
  });

  test('options mints a ceremony, stores it with a deadline, and derives the rp from the admin url', async () => {
    const now = Date.parse('2026-09-09T12:00:00.000Z');
    vi.useFakeTimers({ now });
    const { service, users, stateRows } = setup();

    const options = await service.passkeyRegistrationOptions('1');

    expect(options.rp).toEqual({ name: 'Strapi', id: 'cms.example.com' });
    expect(options.attestation).toBe('none');
    expect(options.authenticatorSelection).toMatchObject({
      residentKey: 'preferred',
      userVerification: 'preferred',
    });
    // The account's random handle, stored at its first ceremony: 32 bytes, not the database id
    const [state] = stateRows;
    expect(state.webauthnUserHandle).toBe(options.user.id);
    expect(isoBase64URL.toBuffer(options.user.id)).toHaveLength(32);
    expect(Buffer.from(isoBase64URL.toBuffer(options.user.id)).toString('utf8')).not.toBe('1');
    expect(options.user.name).toBe('kai@doe.com');

    const row = users.get('1')!;
    expect(row.mfaPasskeyChallenge).toBe(options.challenge);
    expect(new Date(row.mfaPasskeyChallengeExpiresAt as Date).getTime()).toBe(now + 300_000);
  });

  test('options excludes the credentials the user already registered', async () => {
    const { service, passkeyRows } = setup();
    seedPasskeys(passkeyRows, '1', 1);
    passkeyRows[0].credentialId = 'already-here';
    passkeyRows[0].transports = 'internal,hybrid';

    const options = await service.passkeyRegistrationOptions('1');

    // The real (unmocked) `generateRegistrationOptions` stamps `type: 'public-key'` onto every
    // `excludeCredentials` entry it returns. Our own call supplies `id` and `transports` only, so
    // asserting the field here pins that we are reading the library's output rather than echoing
    // our input -- if a version bump stopped adding it, this fails instead of passing silently.
    expect(options.excludeCredentials).toEqual([
      { id: 'already-here', transports: ['internal', 'hybrid'], type: 'public-key' },
    ]);
  });

  test('options skips a stored credentialId that is not valid base64url, logs it, and keeps the well-formed one', async () => {
    const { service, passkeyRows, strapi } = setup();
    seedPasskeys(passkeyRows, '1', 2);
    // A row reachable only by hand-editing today, since the column is written from the library's
    // own base64url `credential.id` -- but the real `generateRegistrationOptions` throws a bare
    // `Error` for a non-base64url exclude-credential id, which would otherwise brick this route for
    // the user permanently (they could never register a replacement while the row exists).
    passkeyRows[0].credentialId = 'not valid!!';

    const options = await service.passkeyRegistrationOptions('1');

    expect(options.excludeCredentials).toEqual([{ id: 'seed-1', type: 'public-key' }]);
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('not valid!!'));
  });

  test('a second options call overwrites the pending ceremony: one slot per user', async () => {
    const { service, users } = setup();

    const first = await service.passkeyRegistrationOptions('1');
    const second = await service.passkeyRegistrationOptions('1');

    expect(second.challenge).not.toBe(first.challenge);
    expect(users.get('1')!.mfaPasskeyChallenge).toBe(second.challenge);
  });

  test('options refuses with the actionable message when the rp cannot be resolved, and writes nothing', async () => {
    const { service, users, strapi } = setup({ adminUrl: 'http://0.0.0.0:1337/admin' });

    await expect(service.passkeyRegistrationOptions('1')).rejects.toThrow(
      'Passkeys are not configured for this deployment. Set admin.auth.mfa.webauthn.rpId.'
    );
    expect(users.get('1')!.mfaPasskeyChallenge).toBeNull();
    expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('0.0.0.0'));
  });

  test('options refuses at the cap, naming the limit, before the browser is ever prompted', async () => {
    const { service, passkeyRows, users } = setup();
    seedPasskeys(passkeyRows, '1', MAX_PASSKEYS_PER_USER);

    await expect(service.passkeyRegistrationOptions('1')).rejects.toThrow(PASSKEY_CAP_MESSAGE);
    expect(users.get('1')!.mfaPasskeyChallenge).toBeNull();
  });

  test('register stores the marshalled credential, records the event and returns four fields', async () => {
    const { service, passkeyRows, events, strapi } = setup();
    const options = await service.passkeyRegistrationOptions('1');
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(verified() as never);

    const created = await service.registerPasskey(
      '1',
      'Work laptop',
      registrationFor(options.challenge) as never
    );

    expect(Object.keys(created).sort()).toEqual(['createdAt', 'id', 'lastUsedAt', 'name'].sort());
    expect(created).toMatchObject({ name: 'Work laptop', lastUsedAt: null });

    expect(passkeyRows).toHaveLength(1);
    const [row] = passkeyRows;
    expect(row.userId).toBe(1);
    expect(row.credentialId).toBe('cred-1');
    expect(row.publicKey).toBe(isoBase64URL.fromBuffer(new Uint8Array([1, 2, 3, 4])));
    expect(row.counter).toBe(0);
    expect(row.transports).toBe('internal,hybrid');
    // The authenticator details, from the verification result
    expect(row).toMatchObject({
      aaguid: 'adce0002-35bc-c60a-648b-0b25f1f05503',
      deviceType: 'multiDevice',
      backupEligible: true,
      backedUp: true,
    });

    expect(vi.mocked(verifyRegistrationResponse)).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: options.challenge,
        expectedOrigin: ['https://cms.example.com'],
        expectedRPID: 'cms.example.com',
        // Defaults to true in the library, so passing false is load-bearing.
        requireUserVerification: false,
      })
    );

    expect(events.find((e) => e.type === 'passkey_registered')).toMatchObject({
      userId: 1,
      metadata: { deviceName: 'Work laptop' },
    });
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.passkey.registered', {
      userId: '1',
    });
  });

  test('the user handle is created once and reused by every later ceremony', async () => {
    const { service, stateRows } = setup();

    const first = await service.passkeyRegistrationOptions('1');
    const second = await service.passkeyRegistrationOptions('1');

    expect(second.user.id).toBe(first.user.id);
    expect(stateRows.filter((row) => row.webauthnUserHandle)).toHaveLength(1);
  });

  test('a single-device credential is stored as not backup eligible', async () => {
    const { service, passkeyRows } = setup();
    const options = await service.passkeyRegistrationOptions('1');
    const result = verified();
    Object.assign(result.registrationInfo, {
      credentialDeviceType: 'singleDevice',
      credentialBackedUp: false,
    });
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(result as never);

    await service.registerPasskey('1', 'Key', registrationFor(options.challenge) as never);

    expect(passkeyRows[0]).toMatchObject({
      deviceType: 'singleDevice',
      backupEligible: false,
      backedUp: false,
    });
  });

  test('register consumes the ceremony, so the same response cannot be replayed', async () => {
    const { service, users } = setup();
    const options = await service.passkeyRegistrationOptions('1');
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(verified() as never);
    const response = registrationFor(options.challenge);

    await service.registerPasskey('1', 'One', response as never);
    expect(users.get('1')!.mfaPasskeyChallenge).toBeNull();

    await expect(service.registerPasskey('1', 'Two', response as never)).rejects.toThrow(
      'That passkey could not be verified.'
    );
  });

  // The stamp is cleared in the same statement as the challenge column. Clearing only the
  // challenge leaves `mfaPasskeyChallengeExpiresAt` behind until the next `disable`.
  test('a successful registration clears the pending expiry stamp alongside the challenge', async () => {
    const { service, users } = setup();
    const options = await service.passkeyRegistrationOptions('1');
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(verified() as never);

    expect(users.get('1')!.mfaPasskeyChallengeExpiresAt).not.toBeNull();

    await service.registerPasskey('1', 'Phone', registrationFor(options.challenge) as never);

    expect(users.get('1')!.mfaPasskeyChallenge).toBeNull();
    expect(users.get('1')!.mfaPasskeyChallengeExpiresAt).toBeNull();
  });

  test('two concurrent submissions of one ceremony: exactly one lands', async () => {
    const { service, passkeyRows } = setup();
    const options = await service.passkeyRegistrationOptions('1');
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(verified() as never);
    const response = registrationFor(options.challenge);

    const results = await Promise.allSettled([
      service.registerPasskey('1', 'A', response as never),
      service.registerPasskey('1', 'B', response as never),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(passkeyRows).toHaveLength(1);
  });

  test('register with no pending ceremony fails before the library is called', async () => {
    const { service } = setup();
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(verified() as never);

    await expect(
      service.registerPasskey('1', 'Nope', registrationFor('some-challenge') as never)
    ).rejects.toThrow('That passkey could not be verified.');
    expect(vi.mocked(verifyRegistrationResponse)).not.toHaveBeenCalled();
  });

  test('a response signed over a different challenge is refused and leaves the ceremony pending', async () => {
    const { service, users } = setup();
    const options = await service.passkeyRegistrationOptions('1');
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(verified() as never);

    await expect(
      service.registerPasskey('1', 'Wrong', registrationFor('not-the-challenge') as never)
    ).rejects.toThrow('That passkey could not be verified.');
    // The conditional consume matched nothing, so the genuine ceremony is untouched.
    expect(users.get('1')!.mfaPasskeyChallenge).toBe(options.challenge);
  });

  test.each([
    ['expired', () => new Date(Date.now() - 1000)],
    ['unparseable', () => 'not-a-date' as unknown as Date],
    ['missing', () => null],
  ])('an %s deadline fails closed', async (_label, stamp) => {
    const { service, users } = setup();
    const options = await service.passkeyRegistrationOptions('1');
    users.get('1')!.mfaPasskeyChallengeExpiresAt = stamp();
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(verified() as never);

    await expect(
      service.registerPasskey('1', 'Late', registrationFor(options.challenge) as never)
    ).rejects.toThrow('That passkey could not be verified.');
    expect(vi.mocked(verifyRegistrationResponse)).not.toHaveBeenCalled();
  });

  test.each([
    [
      'the verifier throws',
      () =>
        vi
          .mocked(verifyRegistrationResponse)
          .mockRejectedValue(new Error('bad attestation') as never),
    ],
    [
      'the verifier reports verified: false',
      () => vi.mocked(verifyRegistrationResponse).mockResolvedValue({ verified: false } as never),
    ],
    [
      'the credential id is over 255 characters',
      () =>
        vi
          .mocked(verifyRegistrationResponse)
          .mockResolvedValue(verified({ id: 'x'.repeat(256) }) as never),
    ],
  ])('%s: one generic message, no row', async (_label, arrange) => {
    const { service, passkeyRows } = setup();
    const options = await service.passkeyRegistrationOptions('1');
    arrange();

    await expect(
      service.registerPasskey('1', 'Nope', registrationFor(options.challenge) as never)
    ).rejects.toThrow('That passkey could not be verified.');
    expect(passkeyRows).toHaveLength(0);
  });

  test('over the cap inside the transaction: the insert rolls back and the limit is named', async () => {
    const { service, passkeyRows, users } = setup();
    const options = await service.passkeyRegistrationOptions('1');
    seedPasskeys(passkeyRows, '1', MAX_PASSKEYS_PER_USER);
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(verified() as never);

    await expect(
      service.registerPasskey('1', 'Eleventh', registrationFor(options.challenge) as never)
    ).rejects.toThrow(PASSKEY_CAP_MESSAGE);

    expect(passkeyRows).toHaveLength(MAX_PASSKEYS_PER_USER);
    // The ceremony was spent before the transaction opened -- a refused registration costs it,
    // and the user starts a fresh one.
    expect(users.get('1')!.mfaPasskeyChallenge).toBeNull();
  });

  test('a unique-constraint violation on credentialId surfaces as the generic 400, never the dialect error', async () => {
    const { service, passkeyMocks, passkeyRows } = setup();
    const dialectError = new Error(`UNIQUE constraint failed: ${PASSKEY_TABLE}.credential_id`);
    vi.mocked(verifyRegistrationResponse).mockResolvedValue(verified() as never);

    const first = await service.passkeyRegistrationOptions('1');
    passkeyMocks.create.mockRejectedValueOnce(dialectError);
    await expect(
      service.registerPasskey('1', 'Taken', registrationFor(first.challenge) as never)
    ).rejects.toThrow('That passkey could not be verified.');

    // A fresh ceremony: the first call's own was consumed regardless of its outcome, so reusing it
    // here would fail at the no-pending-ceremony guard before ever reaching `create` a second time
    // -- which would silently re-test the no-pending-ceremony path instead of the dialect-error
    // translation this case is about.
    const second = await service.passkeyRegistrationOptions('1');
    passkeyMocks.create.mockRejectedValueOnce(dialectError);
    await expect(
      service.registerPasskey('1', 'Taken', registrationFor(second.challenge) as never)
    ).rejects.not.toThrow(new RegExp(PASSKEY_TABLE));

    expect(passkeyMocks.create).toHaveBeenCalledTimes(2);
    expect(passkeyRows).toHaveLength(0);
  });

  test('listPasskeys returns the four public fields, newest first, and never the secret columns', async () => {
    const { service, passkeyRows } = setup();
    seedPasskeys(passkeyRows, '1', 2);
    seedPasskeys(passkeyRows, '2', 1);

    const list = await service.listPasskeys('1');

    expect(list).toHaveLength(2);
    expect(list[0].name).toBe('Seeded 1');
    expect(Object.keys(list[0]).sort()).toEqual(['createdAt', 'id', 'lastUsedAt', 'name'].sort());
    expect(JSON.stringify(list)).not.toContain('AQID');
    expect(JSON.stringify(list)).not.toContain('seed-0');
    await expect(service.countPasskeys('1')).resolves.toBe(2);
  });

  test("countAllPasskeys counts every user's passkeys: what turning the policy off would delete", async () => {
    const { service, passkeyRows } = setup();
    seedPasskeys(passkeyRows, '1', 2);
    seedPasskeys(passkeyRows, '2', 3);

    await expect(service.countAllPasskeys()).resolves.toBe(5);
  });

  // `toIso(row.lastUsedAt)` was already guarded (only called when truthy); `toIso(row.createdAt)`
  // was not, and `new Date(undefined).toISOString()` throws a `RangeError` -- a 500 on the list
  // route for a row a migration never backfilled.
  test('a row with no createdAt reads as the epoch instead of throwing', async () => {
    const { service, passkeyRows } = setup();
    seedPasskeys(passkeyRows, '1', 1);
    (passkeyRows[0] as unknown as { createdAt: unknown }).createdAt = undefined;

    const [entry] = await service.listPasskeys('1');

    expect(entry.createdAt).toBe(new Date(0).toISOString());
  });

  test('with the policy off the list reads empty and the count reads zero, rows or not', async () => {
    const { service, passkeyRows, stored } = setup();
    seedPasskeys(passkeyRows, '1', 3);
    stored.passkeys.enabled = false;

    await expect(service.listPasskeys('1')).resolves.toEqual([]);
    await expect(service.countPasskeys('1')).resolves.toBe(0);
    expect(passkeyRows).toHaveLength(3);
    await expect(service.passkeySettings()).resolves.toEqual({ enabled: false });
  });

  test("deletePasskey removes only the caller's row, records the name, and works while the policy is off", async () => {
    const { service, passkeyRows, events, stored, strapi } = setup();
    seedPasskeys(passkeyRows, '1', 1);
    seedPasskeys(passkeyRows, '2', 1);
    const mine = String(passkeyRows[0].id);
    const theirs = String(passkeyRows[1].id);
    stored.passkeys.enabled = false;

    await expect(service.deletePasskey('1', theirs, { required: false })).resolves.toEqual({
      deleted: false,
      lastFactor: false,
    });
    expect(passkeyRows).toHaveLength(2);

    // The fixture user holds an authenticator app, so this was not the last factor
    await expect(service.deletePasskey('1', mine, { required: false })).resolves.toEqual({
      deleted: true,
      lastFactor: false,
    });
    expect(passkeyRows).toHaveLength(1);
    expect(events.find((e) => e.type === 'passkey_removed')).toMatchObject({
      userId: 1,
      metadata: { deviceName: 'Seeded 0' },
    });
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.passkey.removed', {
      userId: '1',
    });
  });

  test("deletePasskey's write is scoped by userId as well as id, not id alone", async () => {
    const { service, factorMocks, passkeyRows } = setup();
    seedPasskeys(passkeyRows, '1', 1);
    const row = passkeyRows[0];

    await expect(
      service.deletePasskey('1', String(row.id), { required: false })
    ).resolves.toMatchObject({
      deleted: true,
    });

    // The row was already fetched scoped to the caller, but the read and the write are two
    // statements: this asserts the write itself carries `userId` too, rather than trusting the
    // read's scope to still hold by the time the delete runs.
    expect(factorMocks.deleteMany).toHaveBeenCalledWith({
      where: { id: row.id, userId: 1, type: 'passkey' },
    });
  });

  test("clearPasskeys records the administrator's removal and leaves the app and recovery codes", async () => {
    const { service, passkeyRows, events, recoveryRows, strapi } = setup();
    seedPasskeys(passkeyRows, '1', 2);
    seedPasskeys(passkeyRows, '2', 2);
    recoveryRows.push({ id: 1, userId: 1, codeHash: 'h:x', usedAt: null });

    await expect(service.clearPasskeys('1', { byUserId: '9' })).resolves.toEqual({
      count: 2,
      lastFactor: false,
    });
    expect(passkeyRows).toHaveLength(2);
    expect(recoveryRows).toHaveLength(1);
    expect(events.map((e) => [e.type, e.metadata])).toEqual([
      ['passkey_removed', { byUserId: '9', count: 2 }],
    ]);
    // Not the last factor: nobody is signed out
    expect((strapi as any).sessionManager).not.toHaveBeenCalled();
  });

  test('clearPasskeys on an account with none records nothing', async () => {
    const { service, events } = setup();

    await expect(service.clearPasskeys('1', { byUserId: '9' })).resolves.toEqual({
      count: 0,
      lastFactor: false,
    });
    expect(events).toHaveLength(0);
  });

  test('removing the last passkey of a passkey-only account leaves it as disable does', async () => {
    const { service, passkeyRows, recoveryRows, trustedRows } = setup({ enrolled: false });
    seedPasskeys(passkeyRows, '1', 1);
    recoveryRows.push({ id: 1, userId: 1, codeHash: 'h:x', usedAt: null });
    trustedRows.push({
      id: 5,
      userId: 1,
      tokenHash: 't',
      deviceId: null,
      deviceName: null,
      expiresAt: new Date(Date.now() + 60_000),
      lastUsedAt: null,
      createdAt: new Date(),
    } as never);

    await expect(service.isPasskeyLastFactor('1')).resolves.toBe(true);
    await expect(
      service.deletePasskey('1', String(passkeyRows[0].id), { required: false })
    ).resolves.toEqual({
      deleted: true,
      lastFactor: true,
    });

    expect(recoveryRows).toHaveLength(0);
    expect(trustedRows).toHaveLength(0);
    await expect(service.isEnrolled('1')).resolves.toBe(false);
  });

  test('a required account cannot lose its last factor to a passkey removal racing the app removal', async () => {
    const { service, passkeyRows, totpRows, factorMocks, strapi } = setup();
    seedPasskeys(passkeyRows, '1', 1);
    const original = factorMocks.deleteMany.getMockImplementation()!;
    factorMocks.deleteMany.mockImplementationOnce(async (args: any) => {
      // The other request's removal of the app commits first
      totpRows.splice(0, totpRows.length);
      return original(args);
    });

    await expect(
      service.deletePasskey('1', String(passkeyRows[0].id), { required: true })
    ).rejects.toMatchObject({ details: { code: 'MFA_REQUIRED' } });
    // Rolled back, and nothing announced
    expect(passkeyRows).toHaveLength(1);
    expect(strapi.eventHub.emit).not.toHaveBeenCalledWith('admin.mfa.passkey.removed', {
      userId: '1',
    });
  });

  test('an administrator clearing the only factor reports it, and the codes go too', async () => {
    const { service, passkeyRows, recoveryRows } = setup({ enrolled: false });
    seedPasskeys(passkeyRows, '1', 2);
    recoveryRows.push({ id: 1, userId: 1, codeHash: 'h:x', usedAt: null });

    await expect(service.clearPasskeys('1', { byUserId: '9' })).resolves.toEqual({
      count: 2,
      lastFactor: true,
    });
    expect(recoveryRows).toHaveLength(0);
  });

  test('an administrator clearing the only factor signs every session out, then records it', async () => {
    const { service, passkeyRows, events, strapi } = setup({ enrolled: false });
    seedPasskeys(passkeyRows, '1', 1);
    const invalidateRefreshToken = vi.fn(async () => {});
    (strapi as any).sessionManager = Object.assign(
      vi.fn(() => ({ listSessions: vi.fn(async () => []), invalidateRefreshToken })),
      { hasOrigin: () => true }
    );

    await service.clearPasskeys('1', { byUserId: '9' });

    expect(invalidateRefreshToken).toHaveBeenCalledWith('1');
    expect(events.map((e) => [e.type, e.metadata])).toEqual([
      ['disabled', { byUserId: '9' }],
      ['passkey_removed', { byUserId: '9', count: 1 }],
    ]);
  });

  test('an administrator clearing the only factor keeps it when the sessions cannot be signed out', async () => {
    const { service, passkeyRows, events, strapi } = setup({ enrolled: false });
    seedPasskeys(passkeyRows, '1', 1);
    (strapi as any).sessionManager = Object.assign(
      vi.fn(() => ({
        listSessions: vi.fn(async () => []),
        invalidateRefreshToken: vi.fn(async () => {
          throw new Error('session store down');
        }),
      })),
      { hasOrigin: () => true }
    );

    await expect(service.clearPasskeys('1', { byUserId: '9' })).rejects.toThrow(
      'session store down'
    );

    // Rolled back: the passkey is still the account's factor, and nothing was recorded or sent
    expect(passkeyRows).toHaveLength(1);
    await expect(service.isEnrolled('1')).resolves.toBe(true);
    expect(events).toHaveLength(0);
    expect(strapi.eventHub.emit).not.toHaveBeenCalled();
  });

  test('turning the policy off keeps the rows and only the usable view changes', async () => {
    const { service, passkeyRows, stored } = setup({ enrolled: false });
    seedPasskeys(passkeyRows, '1', 2);
    stored.passkeys.enabled = false;

    await expect(service.countStoredPasskeys('1')).resolves.toBe(2);
    await expect(service.passkeysUsable()).resolves.toBe(false);
    await expect(service.isEnrolled('1')).resolves.toBe(true);
    await expect(service.hasUsableFactor('1')).resolves.toBe(false);
    await expect(service.countPasskeyOnlyUsers()).resolves.toBe(1);
    await expect(service.challengeFactors('1')).resolves.toEqual({
      totp: false,
      passkey: false,
      recoveryCode: false,
    });

    stored.passkeys.enabled = true;
    await expect(service.hasUsableFactor('1')).resolves.toBe(true);
    await expect(service.challengeFactors('1')).resolves.toMatchObject({ passkey: true });
  });
});

describe('mfa service: passkey login', () => {
  const ADMIN_URL = 'https://cms.example.com/admin';

  const setup = ({
    enabled = true,
    adminUrl = ADMIN_URL,
    mfaConfig = {},
  }: {
    enabled?: boolean;
    adminUrl?: string;
    mfaConfig?: Record<string, unknown>;
  } = {}) => {
    const stored = { passkeys: { enabled } };
    const fixture = buildMfaFixture({
      strapiOverrides: {
        store: vi.fn(() => ({ get: vi.fn(async () => stored), set: vi.fn() })),
        config: {
          get: vi.fn((key: string, defaultValue?: unknown) => {
            if (key === 'admin.auth.mfa') return { enabled: true, ...mfaConfig };
            if (key === 'admin.absoluteUrl') return adminUrl;
            return defaultValue;
          }),
        },
      },
    });
    const service = createMfaService(defaultDeps(fixture.strapi));
    return { ...fixture, service, stored };
  };

  /** A stored credential for `userId`, matching what `registerPasskey` writes. */
  const seedCredential = (
    rows: PasskeyRowFixture[],
    userId: string,
    overrides: Partial<PasskeyRowFixture> = {}
  ): PasskeyRowFixture => {
    const row: PasskeyRowFixture = {
      id: 100 + rows.length,
      userId,
      credentialId: `cred-${userId}`,
      publicKey: isoBase64URL.fromBuffer(new Uint8Array([9, 8, 7])),
      // Deliberately a string: `biginteger` reads back from the database as one, and the library
      // wants a number.
      counter: '5',
      transports: 'internal',
      name: 'Phone',
      lastUsedAt: null,
      createdAt: new Date(),
      ...overrides,
    };
    rows.push(row);
    return row;
  };

  const assertionFor = (credentialId: string) => ({
    id: credentialId,
    rawId: credentialId,
    type: 'public-key' as const,
    clientExtensionResults: {},
    response: {
      clientDataJSON: 'not-parsed-here',
      authenticatorData: 'not-parsed-here',
      signature: 'not-parsed-here',
    },
  });

  const authVerified = (newCounter = 6) => ({
    verified: true,
    authenticationInfo: { newCounter, credentialID: 'cred-1', userVerified: false },
  });

  beforeEach(() => {
    vi.mocked(verifyAuthenticationResponse).mockReset();
    // `resolveWebauthnRp`'s refusal logs through `warnOnce`, which is deliberately once-per-key-
    // per-process (see `security-settings.ts`) so a misconfigured deployment doesn't spam the
    // log on every request. The registration suite earlier in this file already spends it for
    // `'webauthn.rp'`, so any test here that asserts on a log call needs it reset first --
    // exactly as `mfa-passkeys-rp.vitest.test.ts` does.
    resetSecuritySettingsWarnings();
  });

  test('options stores the challenge on the challenge row and allows only the owner credentials', async () => {
    const { service, passkeyRows, challenges } = setup();
    const mine = seedCredential(passkeyRows, '1');
    seedCredential(passkeyRows, '2', { credentialId: 'cred-other' });
    const { token } = await service.createChallenge('1');

    const options = await service.authenticationOptions(token);

    expect(options.rpId).toBe('cms.example.com');
    expect(options.userVerification).toBe('preferred');
    // `type: 'public-key'` is the real (unmocked) `generateAuthenticationOptions`' own addition to
    // every `allowCredentials` entry -- the same thing the registration suite's
    // `excludeCredentials` assertions already account for.
    expect(options.allowCredentials).toEqual([
      { id: mine.credentialId, transports: ['internal'], type: 'public-key' },
    ]);
    expect(challenges[0].webauthnChallenge).toBe(options.challenge);

    // A retry re-mints cleanly: keyed on the row id alone, overwriting any previous value.
    const again = await service.authenticationOptions(token);
    expect(again.challenge).not.toBe(options.challenge);
    expect(challenges[0].webauthnChallenge).toBe(again.challenge);
  });

  test('options charges no attempt: it evaluates no factor', async () => {
    const { service, passkeyRows, challenges } = setup();
    seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');

    await service.authenticationOptions(token);

    expect(challenges[0].attempts).toBe(0);
  });

  test.each([
    ['an unknown token', async (fixture: ReturnType<typeof setup>, token: string) => `${token}x`],
    [
      'a consumed challenge',
      async (fixture: ReturnType<typeof setup>, token: string) => {
        // The row must stay present with `consumedAt` set -- splicing it out instead exercises
        // the `!challenge` branch, not the `consumedAt` guard this case claims to cover.
        fixture.challenges[0].consumedAt = new Date();
        return token;
      },
    ],
    [
      'an expired challenge',
      async (fixture: ReturnType<typeof setup>, token: string) => {
        fixture.challenges[0].expiresAt = new Date(Date.now() - 1000);
        return token;
      },
    ],
    [
      'an unparseable expiry',
      async (fixture: ReturnType<typeof setup>, token: string) => {
        fixture.challenges[0].expiresAt = 'nonsense' as unknown as Date;
        return token;
      },
    ],
  ])('options refuses %s with one generic message', async (_label, arrange) => {
    const fixture = setup();
    seedCredential(fixture.passkeyRows, '1');
    const { token } = await fixture.service.createChallenge('1');
    const submitted = await arrange(fixture, token);

    await expect(fixture.service.authenticationOptions(submitted)).rejects.toThrow(
      'Could not verify that passkey.'
    );
  });

  test('options refuses when the policy is off, or when the user holds no passkey', async () => {
    const off = setup({ enabled: false });
    seedCredential(off.passkeyRows, '1');
    const offToken = (await off.service.createChallenge('1')).token;
    await expect(off.service.authenticationOptions(offToken)).rejects.toThrow(
      'Could not verify that passkey.'
    );

    const none = setup();
    const noneToken = (await none.service.createChallenge('1')).token;
    await expect(none.service.authenticationOptions(noneToken)).rejects.toThrow(
      'Could not verify that passkey.'
    );
  });

  test('options refuses a throttled account with a RateLimitError, before reading any credential', async () => {
    const { service, passkeyRows, passkeyMocks, stateRows } = setup({
      mfaConfig: { maxUserAttempts: 1 },
    });
    seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    setAttemptWindow(stateRows, '1', 1);

    await expect(service.authenticationOptions(token)).rejects.toThrow(errors.RateLimitError);
    expect(passkeyMocks.findMany).not.toHaveBeenCalled();
  });

  test('options returns the generic message on an RP misconfiguration, with the cause only in the log', async () => {
    const { service, passkeyRows, strapi } = setup({ adminUrl: 'http://0.0.0.0:1337/admin' });
    seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');

    // Deployment information is not something the holder of a challenge token gets to learn.
    await expect(service.authenticationOptions(token)).rejects.toThrow(
      'Could not verify that passkey.'
    );
    expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('0.0.0.0'));
  });

  test('options skips a stored credentialId that is not valid base64url, logs it, and keeps the well-formed one', async () => {
    const { service, passkeyRows, strapi } = setup();
    const good = seedCredential(passkeyRows, '1', { credentialId: 'good-cred' });
    // A row reachable only by hand-editing today, since the column is written from the library's
    // own base64url `credential.id` -- but the real (unmocked) `generateAuthenticationOptions`
    // throws a bare `Error` for a non-base64url `allowCredentials` entry, which would otherwise
    // surface as a 500 on this unauthenticated route and permanently brick it for a user who still
    // holds a perfectly good credential (mirrors the registration path's `excludeCredentials` case
    // above).
    seedCredential(passkeyRows, '1', { credentialId: 'not valid!!' });
    const { token } = await service.createChallenge('1');

    const options = await service.authenticationOptions(token);

    // The shared generic literal is not what the caller sees here: the ceremony still succeeds,
    // and only the well-formed credential is offered.
    expect(options.allowCredentials).toEqual([
      { id: good.credentialId, transports: ['internal'], type: 'public-key' },
    ]);
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('not valid!!'));
  });

  test('options refuses when the challenge write finds the row already consumed by a concurrent request', async () => {
    const { service, passkeyRows, challenges, strapi } = setup();
    seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');

    // `usableChallenge`'s own read finds the row -- still present, still valid -- but by the time
    // this path's conditional write runs, a concurrent request has consumed it. The write's own
    // affected-row count is what must decide this, not a silent write against a row that is gone.
    const updateMany = (strapi.db.query(CHALLENGE_UID) as { updateMany: Mock }).updateMany;
    const original = updateMany.getMockImplementation()!;
    updateMany.mockImplementationOnce((args: unknown) => {
      challenges.splice(0, challenges.length);
      return original(args);
    });

    await expect(service.authenticationOptions(token)).rejects.toThrow(
      'Could not verify that passkey.'
    );
  });

  test('a successful assertion updates the counter and lastUsedAt, notifies without a row, and consumes the challenge', async () => {
    const { service, passkeyRows, challenges, events, strapi } = setup();
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue(authVerified(11) as never);

    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).resolves.toEqual({ userId: '1' });

    // `Number(row.counter)` on a `biginteger` read back as a string.
    expect(vi.mocked(verifyAuthenticationResponse)).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRPID: 'cms.example.com',
        expectedOrigin: ['https://cms.example.com'],
        requireUserVerification: false,
        credential: {
          id: row.credentialId,
          publicKey: isoBase64URL.toBuffer(row.publicKey),
          counter: 5,
          transports: ['internal'],
        },
      })
    );

    expect(passkeyRows[0].counter).toBe(11);
    expect(passkeyRows[0].lastUsedAt).toBeInstanceOf(Date);
    expect(challenges).toHaveLength(0);
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.passkey.used', { userId: '1' });
    expect(events.filter((e) => e.type === 'passkey_used')).toHaveLength(0);
  });

  describe('the user handle a discoverable credential returns', () => {
    const withHandle = (credentialId: string, userHandle: string) => {
      const assertion = assertionFor(credentialId);
      return { ...assertion, response: { ...assertion.response, userHandle } };
    };

    test("is accepted when it is the account's own", async () => {
      const { service, passkeyRows, stateRows } = setup();
      const row = seedCredential(passkeyRows, '1');
      stateRows.push({ id: 1, userId: 1, webauthnUserHandle: 'own-handle' } as never);
      const { token } = await service.createChallenge('1');
      await service.authenticationOptions(token);
      vi.mocked(verifyAuthenticationResponse).mockResolvedValue(authVerified(11) as never);

      await expect(
        service.verifyAssertion(token, withHandle(row.credentialId, 'own-handle') as never)
      ).resolves.toEqual({ userId: '1' });
    });

    test('is refused, as one spent attempt, when it is not', async () => {
      const { service, passkeyRows, stateRows, challenges } = setup();
      const row = seedCredential(passkeyRows, '1');
      stateRows.push({ id: 1, userId: 1, webauthnUserHandle: 'own-handle' } as never);
      const { token } = await service.createChallenge('1');
      await service.authenticationOptions(token);
      vi.mocked(verifyAuthenticationResponse).mockResolvedValue(authVerified(11) as never);

      await expect(
        service.verifyAssertion(token, withHandle(row.credentialId, 'another-handle') as never)
      ).rejects.toThrow('Could not verify that passkey.');
      // The challenge survives for another try, with the attempt charged
      expect(challenges[0].attempts).toBe(1);
      expect(passkeyRows[0].counter).toBe('5');
    });

    test('is refused when the account has no handle on file', async () => {
      const { service, passkeyRows } = setup();
      const row = seedCredential(passkeyRows, '1');
      const { token } = await service.createChallenge('1');
      await service.authenticationOptions(token);
      vi.mocked(verifyAuthenticationResponse).mockResolvedValue(authVerified(11) as never);

      await expect(
        service.verifyAssertion(token, withHandle(row.credentialId, 'some-handle') as never)
      ).rejects.toThrow('Could not verify that passkey.');
    });
  });

  test('a successful assertion records that a synced passkey is now backed up', async () => {
    const { service, passkeyRows } = setup();
    const row = seedCredential(passkeyRows, '1', { backedUp: false } as never);
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 6, credentialBackedUp: true },
    } as never);

    await service.verifyAssertion(token, assertionFor(row.credentialId) as never);

    expect(passkeyRows[0]).toMatchObject({ backedUp: true });
  });

  test('two concurrent successful assertions: exactly one wins the challenge', async () => {
    // The cap is explicit so it is visibly above 2: both assertions must be allowed to run and
    // race for the challenge, rather than one losing to a spent attempt budget.
    const { service, passkeyRows } = setup({ mfaConfig: { maxChallengeAttempts: 5 } });
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue(authVerified() as never);

    const results = await Promise.allSettled([
      service.verifyAssertion(token, assertionFor(row.credentialId) as never),
      service.verifyAssertion(token, assertionFor(row.credentialId) as never),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  test('two concurrent successful assertions: the loser emits no passkey_used notice and no challenge_failed', async () => {
    const { service, passkeyRows, events, strapi } = setup({
      mfaConfig: { maxChallengeAttempts: 5 },
    });
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue(authVerified() as never);

    const results = await Promise.allSettled([
      service.verifyAssertion(token, assertionFor(row.credentialId) as never),
      service.verifyAssertion(token, assertionFor(row.credentialId) as never),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    // The counter/lastUsedAt write and the notify both run after the consume decides the race, so
    // only the racer that wins ever reaches either -- a lost race must not announce success for an
    // operation it was refused, and must not be charged as a verification failure either.
    const passkeyUsedCalls = (strapi.eventHub.emit as Mock).mock.calls.filter(
      ([type]) => type === 'admin.mfa.passkey.used'
    );
    expect(passkeyUsedCalls).toHaveLength(1);
    expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(0);
  });

  // A read and a write are two separate statements, so carrying the owner scope on the read
  // alone is not enough: the write must repeat it. This one matters most, because it advances
  // the clone-detection counter.
  test("a successful assertion's counter/lastUsedAt write is scoped by userId as well as id, not id alone", async () => {
    const { service, passkeyRows, factorMocks } = setup();
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue(authVerified() as never);

    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).resolves.toEqual({ userId: '1' });

    expect(factorMocks.update).toHaveBeenCalledWith({
      where: { id: row.id, userId: 1, type: 'passkey' },
      data: { counter: 6, lastUsedAt: expect.any(Date) },
    });
  });

  test('a failed assertion charges both tiers: the per-challenge counter and challenge_failed', async () => {
    const { service, passkeyRows, challenges, events, strapi } = setup();
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue({ verified: false } as never);

    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).rejects.toThrow('Could not verify that passkey.');

    expect(challenges[0].attempts).toBe(1);
    expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(1);
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.challenge.failed', {
      userId: '1',
    });
  });

  test('the attempt is charged before verification, so a crashing verifier still costs one', async () => {
    const { service, passkeyRows, challenges, events } = setup();
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    // The library raises on a counter regression -- the clone signal -- and this is that path.
    vi.mocked(verifyAuthenticationResponse).mockRejectedValue(
      new Error('Response counter value 3 was lower than 5') as never
    );

    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).rejects.toThrow('Could not verify that passkey.');

    expect(challenges[0].attempts).toBe(1);
    expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(1);
    expect(passkeyRows[0].counter).toBe('5');
    expect(passkeyRows[0].lastUsedAt).toBeNull();
  });

  test('running the per-challenge cap out refuses every later assertion, verified or not', async () => {
    const { service, passkeyRows, challenges } = setup({ mfaConfig: { maxChallengeAttempts: 1 } });
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue({ verified: false } as never);

    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).rejects.toThrow('Could not verify that passkey.');

    // A genuine assertion cannot rescue the exhausted challenge. The refused request leaves the
    // row to the expiry sweep: a concurrent request that won the last attempt may still use it.
    vi.mocked(verifyAuthenticationResponse).mockClear();
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue({
      verified: true,
      authenticationInfo: { newCounter: 1 },
    } as never);
    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).rejects.toThrow('Could not verify that passkey.');
    expect(verifyAuthenticationResponse).not.toHaveBeenCalled();
    expect(challenges).toHaveLength(1);
    expect(challenges[0].attempts).toBe(1);
  });

  // Nothing pinned that the per-challenge attempt budget is SHARED across the TOTP/recovery
  // path (`verifyChallenge`) and the passkey path (`verifyAssertion`) -- every existing exhaustion
  // test only ever spends its own path's guesses against a cap sized for it. Both charge the same
  // `attempts` column on the same challenge row with the same `WHERE id = ? AND attempts < ?`
  // predicate, so this interleaves two TOTP guesses and two passkey guesses against one challenge
  // configured for four attempts, then proves the fifth guess -- on either path -- finds the
  // budget already spent.
  test('the per-challenge attempt budget is shared with the TOTP/recovery path, not tracked separately', async () => {
    const cap = 4;
    const { service, passkeyRows, challenges } = setup({
      mfaConfig: { maxChallengeAttempts: cap },
    });
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue({ verified: false } as never);

    // Two wrong TOTP codes against this challenge...
    await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });
    await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(challenges[0].attempts).toBe(2);

    // ...and two wrong passkey assertions against the SAME token spend the rest of the SAME
    // budget, not a fresh one of their own.
    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).rejects.toThrow('Could not verify that passkey.');
    expect(challenges[0].attempts).toBe(3);

    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).rejects.toThrow('Could not verify that passkey.');
    expect(challenges[0].attempts).toBe(4);

    // A fifth guess, on EITHER path, finds the budget already spent and is refused -- proof there
    // is one counter shared by both paths, not two independent ones.
    await expect(service.verifyChallenge(token, '000000')).resolves.toEqual({
      ok: false,
      reason: 'exhausted',
    });
    expect(challenges[0].attempts).toBe(4);
  });

  test('verify without options: no stored WebAuthn challenge is a charged failure', async () => {
    const { service, passkeyRows, challenges, events } = setup();
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');

    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).rejects.toThrow('Could not verify that passkey.');

    expect(challenges[0].attempts).toBe(1);
    expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(1);
    expect(vi.mocked(verifyAuthenticationResponse)).not.toHaveBeenCalled();
  });

  test("another account's passkey finds no row: the lookup is scoped to the challenge's owner", async () => {
    const { service, passkeyRows, events } = setup();
    seedCredential(passkeyRows, '1');
    const theirs = seedCredential(passkeyRows, '2', { credentialId: 'cred-theirs' });
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue(authVerified() as never);

    await expect(
      service.verifyAssertion(token, assertionFor(theirs.credentialId) as never)
    ).rejects.toThrow('Could not verify that passkey.');

    expect(vi.mocked(verifyAuthenticationResponse)).not.toHaveBeenCalled();
    expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(1);
    // Untouched: a foreign row is refused, never modified.
    expect(passkeyRows.find((r) => r.credentialId === 'cred-theirs')!.lastUsedAt).toBeNull();
  });

  test('the policy off refuses with rows still present, charging no attempt and recording nothing', async () => {
    const { service, passkeyRows, challenges, events, stored } = setup();
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    stored.passkeys.enabled = false;

    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).rejects.toThrow('Could not verify that passkey.');

    expect(challenges[0].attempts).toBe(0);
    expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(0);
  });

  test('an RP misconfiguration met mid-verify charges the attempt but records no event', async () => {
    // A deployment fault is not a verification outcome, so it must not look like one in the
    // account's failure history -- but it is met after the increment, which is what stops a
    // misconfiguration being distinguishable from a bad credential.
    const { service, passkeyRows, challenges, events, strapi } = setup();
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    strapi.config.get = vi.fn((key: string, defaultValue?: unknown) => {
      if (key === 'admin.auth.mfa') return { enabled: true };
      if (key === 'admin.absoluteUrl') return 'http://0.0.0.0:1337/admin';
      return defaultValue;
    });

    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).rejects.toThrow('Could not verify that passkey.');

    expect(challenges[0].attempts).toBe(1);
    expect(events.filter((e) => e.type === 'challenge_failed')).toHaveLength(0);
    expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('0.0.0.0'));
  });

  test('a throttled account is a RateLimitError, before any attempt is charged', async () => {
    const { service, passkeyRows, challenges, stateRows } = setup({
      mfaConfig: { maxUserAttempts: 1 },
    });
    const row = seedCredential(passkeyRows, '1');
    const { token } = await service.createChallenge('1');
    await service.authenticationOptions(token);
    setAttemptWindow(stateRows, '1', 1);

    await expect(
      service.verifyAssertion(token, assertionFor(row.credentialId) as never)
    ).rejects.toThrow(errors.RateLimitError);
    expect(challenges[0].attempts).toBe(0);
  });
});

describe('mfa service: confirming an enrolment', () => {
  /** A session store holding the caller's login; `failing` makes the eviction throw. */
  const withSessions = (strapi: Record<string, unknown>, { failing = false } = {}) => {
    const order: string[] = [];
    const invalidateOtherFamilies = vi.fn(async (_userId: string, keep: string) => {
      if (failing) {
        throw new Error('session store down');
      }
      order.push(`evict:all-but:${keep}`);
    });
    const invalidateRefreshToken = vi.fn(async () => {
      order.push('evict:all');
    });
    strapi.sessionManager = Object.assign(
      vi.fn(() => ({
        findSession: vi.fn(async (id: string) =>
          id === 's-current'
            ? { sessionId: id, familyId: 'family-current', userId: '1', origin: 'admin' }
            : null
        ),
        invalidateOtherFamilies,
        invalidateRefreshToken,
      })),
      { hasOrigin: () => true }
    );
    return { invalidateOtherFamilies, invalidateRefreshToken, order };
  };

  const setup = () => {
    const fixture = buildStrapi();
    const service = createMfaService(defaultDeps(fixture.strapi));
    const confirm = async (keepSessionId?: string) => {
      const { secret } = await service.beginEnrolment('1');
      return service.confirmEnrolment(
        '1',
        generateTotp({ secret: base32Decode(secret), step: 30, digits: 6 }),
        { keepSessionId, metadata: { deviceName: 'Firefox' } }
      );
    };
    return { ...fixture, service, confirm };
  };

  test('a first enrolment returns the codes, keeps the caller login, then records it as seen', async () => {
    const { strapi, events, confirm } = setup();
    const { invalidateOtherFamilies, order } = withSessions(strapi as never);

    const result = await confirm('s-current');

    expect(result).toEqual({
      recoveryCodes: expect.arrayContaining([expect.any(String)]),
      replaced: false,
    });
    expect(invalidateOtherFamilies).toHaveBeenCalledWith('1', 'family-current');
    expect(order).toEqual(['evict:all-but:family-current']);
    const enabled = events.filter((event) => event.type === 'enabled');
    expect(enabled).toEqual([
      expect.objectContaining({ metadata: { deviceName: 'Firefox' }, seenAt: expect.any(Date) }),
    ]);
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.enabled', { userId: '1' });
  });

  test('a replacement is recorded as a notice the other logins see', async () => {
    const { strapi, events, confirm } = setup();
    withSessions(strapi as never);
    vi.useFakeTimers({ toFake: ['Date'] });
    let second;
    try {
      await confirm('s-current');
      // The next code: the one just spent cannot confirm the replacement
      vi.advanceTimersByTime(30_000);
      second = await confirm('s-current');
    } finally {
      vi.useRealTimers();
    }

    expect(second.replaced).toBe(true);
    expect(events.filter((event) => event.type === 'authenticator_replaced')).toEqual([
      expect.objectContaining({ seenAt: null }),
    ]);
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.authenticator.replaced', {
      userId: '1',
    });
  });

  test('without a caller session every login is signed out', async () => {
    const { strapi, confirm } = setup();
    const { invalidateRefreshToken, invalidateOtherFamilies } = withSessions(strapi as never);

    await confirm();

    expect(invalidateRefreshToken).toHaveBeenCalledWith('1');
    expect(invalidateOtherFamilies).not.toHaveBeenCalled();
  });

  test('a wrong code evicts nobody and records nothing', async () => {
    const { strapi, service, events } = setup();
    const { invalidateOtherFamilies, invalidateRefreshToken } = withSessions(strapi as never);
    await service.beginEnrolment('1');

    await expect(
      service.confirmEnrolment('1', '000000', { keepSessionId: 's-current' })
    ).rejects.toMatchObject({ name: 'ValidationError' });

    expect(invalidateOtherFamilies).not.toHaveBeenCalled();
    expect(invalidateRefreshToken).not.toHaveBeenCalled();
    expect(events.filter((event) => event.type === 'enabled')).toHaveLength(0);
    expect(strapi.eventHub.emit).not.toHaveBeenCalledWith('admin.mfa.enabled', { userId: '1' });
  });

  test('a failed eviction is reported and nothing is recorded or announced', async () => {
    const { strapi, events, confirm } = setup();
    withSessions(strapi as never, { failing: true });

    await expect(confirm('s-current')).rejects.toThrow('session store down');

    expect(events.filter((event) => event.type === 'enabled')).toHaveLength(0);
    expect(strapi.eventHub.emit).not.toHaveBeenCalledWith('admin.mfa.enabled', { userId: '1' });
  });
});

describe('mfa service: regenerating recovery codes', () => {
  test('issues a new set, records it as regenerated and announces it', async () => {
    const { strapi, events, recoveryRows } = buildStrapi();
    const service = createMfaService(defaultDeps(strapi));

    const codes = await service.regenerateRecoveryCodes('1');

    expect(codes).toHaveLength(MFA_DEFAULTS.recoveryCodeCount);
    expect(recoveryRows).toHaveLength(MFA_DEFAULTS.recoveryCodeCount);
    // The acknowledgement marker and the notice are separate rows
    expect(events.map((event) => event.type)).toEqual([
      'recovery_codes_issued',
      'recovery_codes_regenerated',
    ]);
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('admin.mfa.recovery.codes.regenerated', {
      userId: '1',
    });
  });
});
