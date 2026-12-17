import { getService } from '../../utils';

/** The two-factor settings actions. Registered only while the feature is on (see `bootstrap.ts`),
 * as EE actions are gated on their licence. */
export const MFA_ACTION_UIDS: ReadonlySet<string> = new Set([
  'security-settings.read',
  'security-settings.update',
]);

const MFA_ACTION_IDS: ReadonlySet<string> = new Set(
  Array.from(MFA_ACTION_UIDS, (uid) => `admin::${uid}`)
);

/**
 * Whether an action is unregistered only because the feature owning it is off. A role's grant of
 * such an action is dormant, not stale: deleting it would silently drop the grant the next time
 * the feature is turned on.
 */
export const isDormantAction = (actionId: string): boolean =>
  MFA_ACTION_IDS.has(actionId) && !getService('mfa').isEnabled();
