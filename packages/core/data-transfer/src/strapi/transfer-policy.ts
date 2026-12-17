import type { Core, UID } from '@strapi/types';

import { ProviderTransferError } from '../errors/providers';
import type { IEntity, ILink } from '../types';
import type { IRestoreOptions } from './providers/local-destination/strategies/restore';

const ADMIN_UID_PREFIX = 'admin::';

export const OFFICIAL_TRANSFER_IGNORED_TYPES = [
  'plugin::content-releases.release',
  'plugin::content-releases.release-action',
] as const;

type SchemaAttribute = {
  type?: string;
  target?: string;
  relation?: string;
  component?: string;
  components?: string[];
  repeatable?: boolean;
  morphColumn?: { typeField?: string };
  owner?: boolean;
  joinColumn?: { name?: string };
};

type Schema = { attributes?: Record<string, SchemaAttribute> };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isProtectedRemotePushType = (uid: string): boolean => uid.startsWith(ADMIN_UID_PREFIX);

export const isIgnoredOfficialTransferType = (uid: string): boolean =>
  isProtectedRemotePushType(uid) ||
  OFFICIAL_TRANSFER_IGNORED_TYPES.includes(uid as (typeof OFFICIAL_TRANSFER_IGNORED_TYPES)[number]);

export const getIgnoredOfficialTransferTypes = (): string[] => [...OFFICIAL_TRANSFER_IGNORED_TYPES];

export const getProtectedTransferUIDs = (strapi: Core.Strapi): string[] => {
  const contentTypes = Object.keys(strapi.contentTypes);
  const models = strapi.get('models').get() as Array<{ uid: string }>;

  return [
    ...new Set(
      [...contentTypes, ...models.map(({ uid }) => uid)].filter(isProtectedRemotePushType)
    ),
  ];
};

/**
 * `core_store` rows that hold the admin's two-factor policy. They exist only on an install that has
 * run with the `unstableAdminMfa` future flag, so keeping them out of every transfer changes nothing
 * for one that never has. Kept whatever the destination's flag: a policy written while the flag is
 * off would apply the day it is turned on.
 */
const ADMIN_MFA_CORE_STORE_KEYS = [
  // `admin::security-settings`: enforcement mode, grace period, trusted devices, passkeys
  'core_admin_security-settings',
  // `admin::mfa` `syncFeatureState`: whether the feature was on at the last boot
  'core_admin_mfa-feature-state',
] as const;

/**
 * The admin authentication settings (SSO auto-registration, default role, SSO-locked roles). With
 * two-factor authentication on, the SSO-locked roles decide who is exempt from it, so the row is
 * kept out of transfers then. With the flag off it transfers as before.
 */
const ADMIN_AUTH_CORE_STORE_KEY = 'core_admin_auth';

/** Read here rather than imported: data-transfer does not depend on the admin package. */
const ADMIN_MFA_FUTURE_FLAG = 'unstableAdminMfa';

const isAdminMfaFlagOn = (strapi: Core.Strapi): boolean => {
  const future = (strapi as { features?: Partial<Core.Strapi['features']> }).features?.future;
  return typeof future?.isEnabled === 'function' && future.isEnabled(ADMIN_MFA_FUTURE_FLAG);
};

/**
 * The `core_store` keys a transfer never writes or deletes on the destination: the admin's security
 * policy is changed through the admin, with its permissions and confirmation, not by a transfer.
 * Applies to every transfer into a local Strapi (remote push, import, local transfer).
 */
export const getProtectedCoreStoreKeys = (strapi: Core.Strapi): string[] => [
  ...ADMIN_MFA_CORE_STORE_KEYS,
  ...(isAdminMfaFlagOn(strapi) ? [ADMIN_AUTH_CORE_STORE_KEY] : []),
];

/**
 * The characters a `core_store` key may have in a transfer: the ones Strapi's own keys use
 * (`model_def_plugin::users-permissions.user`, `plugin_upload_settings`, `core_admin_auth`,
 * `homepage-layout:7`). Plain ASCII, no whitespace.
 */
const CORE_STORE_KEY_PATTERN = /^[A-Za-z0-9_.:@/-]+$/;

/**
 * The ASCII letters and digits of a key, lowercased, with everything else dropped. Only applied to
 * ASCII keys, where it covers every way a database collation can equate two keys (case, padding,
 * and here also any separator). Used only to refuse keys, never to accept one.
 */
const asciiKeySkeleton = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, '');

const TWO_FACTOR_POLICY_KEY_SKELETONS: ReadonlySet<string> = new Set(
  ADMIN_MFA_CORE_STORE_KEYS.map((key) => asciiKeySkeleton(key))
);

/**
 * Whether a key outside `CORE_STORE_KEY_PATTERN` could be read back as a two-factor policy key.
 * Any non-ASCII character makes it possible on some collation (accents, fullwidth forms, ligatures,
 * stroke letters...), so such a key is refused outright rather than folded by hand.
 */
const mayCollideWithTwoFactorPolicyKey = (key: string): boolean =>
  /[^\p{ASCII}]/u.test(key) || TWO_FACTOR_POLICY_KEY_SKELETONS.has(asciiKeySkeleton(key));

export type CoreStoreKeyCheck = 'allowed' | 'protected' | 'invalid';

/**
 * Whether a transfer may write a `core_store` row with this key. Decided from the key alone, never
 * from what the destination holds:
 *
 * - `invalid`: not a string, or a character outside `CORE_STORE_KEY_PATTERN` when the two-factor
 *   flag is on, the key is not ASCII, or it matches a two-factor policy key on its letters and
 *   digits. Databases compare
 *   keys through their collation (MySQL's default ignores case, accents, width and trailing
 *   spaces), so a key with any other character could be the row a later lookup of a protected key
 *   finds. No such key is ever written.
 * - `protected`: one of `getProtectedCoreStoreKeys`, in any case. Within the allowed characters,
 *   comparing lowercased is the equality every supported database's collation gives.
 */
export const checkCoreStoreKey = (strapi: Core.Strapi, key: unknown): CoreStoreKeyCheck => {
  if (typeof key !== 'string') {
    return 'invalid';
  }
  if (!CORE_STORE_KEY_PATTERN.test(key)) {
    // With the flag on, no key outside the pattern is written. With it off, ASCII keys keep
    // transferring as before unless they match a two-factor policy key on their letters and
    // digits, and non-ASCII keys are refused: the flag may be turned on later, and the database
    // could then read such a row as the real one.
    if (isAdminMfaFlagOn(strapi) || mayCollideWithTwoFactorPolicyKey(key)) {
      return 'invalid';
    }
  }
  const lowered = key.toLowerCase();
  return getProtectedCoreStoreKeys(strapi).some(
    (protectedKey) => protectedKey.toLowerCase() === lowered
  )
    ? 'protected'
    : 'allowed';
};

export const normalizeRemoteRestoreOptions = (
  strapi: Core.Strapi,
  restore: IRestoreOptions = {}
): IRestoreOptions => {
  const protectedUIDs = getProtectedTransferUIDs(strapi);
  const entities = { ...restore.entities };

  delete entities.filters;

  return {
    ...restore,
    entities: {
      ...entities,
      ...(entities.include
        ? { include: entities.include.filter((uid) => !isProtectedRemotePushType(uid)) }
        : {}),
      exclude: [...new Set([...(entities.exclude ?? []), ...protectedUIDs])],
    },
  };
};

const protectedTypeError = (uid: string, path: string) =>
  new ProviderTransferError(`Remote push cannot transfer protected type "${uid}" at ${path}`);

const invalidPayloadError = (path: string, reason: string) =>
  new ProviderTransferError(`Remote push received invalid relation payload at ${path}: ${reason}`);

const getSchema = (strapi: Core.Strapi, uid: string, path: string): Schema => {
  const schema = strapi.getModel(uid as UID.Schema) as Schema | undefined;

  if (!schema) {
    throw invalidPayloadError(path, `unknown schema "${uid}"`);
  }

  return schema;
};

const getDatabaseSchema = (strapi: Core.Strapi, uid: string, path: string): Schema => {
  const schema = strapi.db.metadata.get(uid as UID.Schema) as Schema | undefined;

  if (!schema) {
    throw invalidPayloadError(path, `unknown database schema "${uid}"`);
  }

  return schema;
};

const assertPolymorphicValueAllowed = (value: unknown, typeField: string, path: string) => {
  const values = Array.isArray(value) ? value : [value];

  for (const entry of values) {
    if (!isRecord(entry) || typeof entry[typeField] !== 'string') {
      throw invalidPayloadError(path, `missing polymorphic discriminator "${typeField}"`);
    }

    const target = entry[typeField];
    if (isProtectedRemotePushType(target)) {
      throw protectedTypeError(target, path);
    }
  }
};

const assertComponentValueAllowed = (
  strapi: Core.Strapi,
  componentUID: string,
  value: unknown,
  path: string,
  repeatable: boolean
) => {
  if (!repeatable && value === null) {
    return;
  }

  const values = repeatable ? value : [value];

  if ((repeatable && !Array.isArray(value)) || !Array.isArray(values)) {
    throw invalidPayloadError(path, 'expected component value');
  }

  for (const entry of values) {
    if (!isRecord(entry)) {
      throw invalidPayloadError(path, 'expected component object');
    }
    assertSchemaDataAllowed(strapi, componentUID, entry, path);
  }
};

const assertDynamicZoneValueAllowed = (
  strapi: Core.Strapi,
  componentUIDs: string[],
  value: unknown,
  path: string
) => {
  if (!Array.isArray(value)) {
    throw invalidPayloadError(path, 'expected dynamic zone array');
  }

  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.__component !== 'string') {
      throw invalidPayloadError(path, 'missing dynamic zone component discriminator');
    }

    const componentUID = entry.__component;
    if (!componentUIDs.includes(componentUID)) {
      throw invalidPayloadError(path, `unsupported dynamic zone component "${componentUID}"`);
    }

    assertSchemaDataAllowed(strapi, componentUID, entry, path);
  }
};

const assertSchemaDataAllowed = (
  strapi: Core.Strapi,
  uid: string,
  data: Record<string, unknown>,
  path: string
) => {
  const schema = getSchema(strapi, uid, path);
  const databaseSchema = getDatabaseSchema(strapi, uid, path);

  for (const [field, value] of Object.entries(data)) {
    const attribute = schema.attributes?.[field];
    if (!attribute) {
      const protectedOwnerRelation = Object.values(databaseSchema.attributes ?? {}).find(
        (candidate) =>
          candidate.type === 'relation' &&
          candidate.owner === true &&
          candidate.target &&
          isProtectedRemotePushType(candidate.target) &&
          candidate.joinColumn?.name === field
      );

      if (protectedOwnerRelation?.target) {
        throw protectedTypeError(protectedOwnerRelation.target, `${path}.${field}`);
      }
      continue;
    }

    const fieldPath = `${path}.${field}`;
    if (attribute.type === 'relation') {
      if (attribute.target && isProtectedRemotePushType(attribute.target)) {
        throw protectedTypeError(attribute.target, fieldPath);
      }
      if (attribute.relation?.startsWith('morph')) {
        assertPolymorphicValueAllowed(
          value,
          attribute.morphColumn?.typeField ?? '__type',
          fieldPath
        );
      }
    } else if (attribute.type === 'component' && attribute.component) {
      assertComponentValueAllowed(
        strapi,
        attribute.component,
        value,
        fieldPath,
        attribute.repeatable === true
      );
    } else if (attribute.type === 'dynamiczone') {
      assertDynamicZoneValueAllowed(strapi, attribute.components ?? [], value, fieldPath);
    }
  }
};

export const assertRemoteEntityAllowed = (strapi: Core.Strapi, entity: IEntity): void => {
  if (isProtectedRemotePushType(entity.type)) {
    throw protectedTypeError(entity.type, entity.type);
  }

  if (!isRecord(entity.data)) {
    throw invalidPayloadError(entity.type, 'expected entity data object');
  }

  assertSchemaDataAllowed(strapi, entity.type, entity.data, entity.type);
};

export const assertRemoteLinkAllowed = (link: ILink): void => {
  if (isProtectedRemotePushType(link.left.type)) {
    throw protectedTypeError(link.left.type, 'link.left');
  }
  if (isProtectedRemotePushType(link.right.type)) {
    throw protectedTypeError(link.right.type, 'link.right');
  }
};
