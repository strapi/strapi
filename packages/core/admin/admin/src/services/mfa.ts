import { adminApi } from './api';

import type {
  DeletePasskey,
  DeleteUserPasskeys,
  Enrol,
  ListPasskeys,
  ListTrustedDevices,
  ListUserPasskeys,
  ListUserTrustedDevices,
  MarkNoticesSeen,
  Me,
  Notices,
  PasskeyRegistrationOptions,
  RecentEvents,
  RegenerateRecoveryCodes,
  RegisterPasskey,
  RevokeTrustedDevice,
  RevokeUserTrustedDevices,
  ResetUser,
  UnlockUser,
  VerifyEnrolment,
} from '../../../shared/contracts/mfa';

/**
 * TEMPORARY, until the step-up client lands: the inline credentials these mutations still send.
 * The server now refuses them and expects a step-up token from `POST /mfa/reauth` in the
 * `X-Strapi-Reauth` header instead (see `REAUTH_HEADER` in the contracts). Replace every use with
 * a `reauthToken` argument sent as that header.
 */
type LegacyReauthBody = { password?: string; code?: string };

/** The only responses carrying a secret or a recovery code are `enrol`, `verifyEnrolment` and
 * `regenerateRecoveryCodes`. Those land in the mutation cache like any other, which is why each
 * carries a `fixedCacheKey` its dialog can `reset()` on close. */
const mfaService = adminApi
  .enhanceEndpoints({
    addTagTypes: [
      'Mfa',
      'MfaNotices',
      'User',
      'TrustedDevices',
      'UserTrustedDevices',
      'Passkeys',
      'UserPasskeys',
    ],
  })
  .injectEndpoints({
    endpoints: (builder) => ({
      getMfaStatus: builder.query<Me.Response['data'], void>({
        query: () => ({ method: 'GET', url: '/admin/mfa/me' }),
        transformResponse(res: Me.Response) {
          return res.data;
        },
        providesTags: ['Mfa'],
      }),
      enrolMfa: builder.mutation<Enrol.Response['data'], LegacyReauthBody>({
        query: (body) => ({ method: 'POST', url: '/admin/mfa/enrol', data: body }),
        transformResponse(res: Enrol.Response) {
          return res.data;
        },
      }),
      verifyMfaEnrolment: builder.mutation<
        VerifyEnrolment.Response['data'],
        VerifyEnrolment.Request['body']
      >({
        query: (body) => ({ method: 'POST', url: '/admin/mfa/enrol/verify', data: body }),
        transformResponse(res: VerifyEnrolment.Response) {
          return res.data;
        },
        // Not `Passkeys`: `completeEnrolment` leaves them in place, because a new authenticator app says
        // nothing about the user's security keys.
        invalidatesTags: ['Mfa', 'MfaNotices', 'TrustedDevices'],
      }),
      regenerateRecoveryCodes: builder.mutation<
        RegenerateRecoveryCodes.Response['data'],
        LegacyReauthBody
      >({
        query: (body) => ({ method: 'POST', url: '/admin/mfa/recovery-codes', data: body }),
        transformResponse(res: RegenerateRecoveryCodes.Response) {
          return res.data;
        },
        // `MfaNotices`: a regeneration records a `recovery_codes_regenerated` event.
        invalidatesTags: ['Mfa', 'MfaNotices'],
      }),
      // `void` rather than the empty body type, so callers invoke it as `acknowledge()`.
      acknowledgeRecoveryCodes: builder.mutation<void, void>({
        query: () => ({ method: 'POST', url: '/admin/mfa/recovery-codes/ack' }),
        invalidatesTags: ['Mfa'],
      }),
      disableMfa: builder.mutation<void, LegacyReauthBody>({
        query: (body) => ({ method: 'POST', url: '/admin/mfa/disable', data: body }),
        invalidatesTags: ['Mfa', 'MfaNotices', 'TrustedDevices', 'Passkeys'],
      }),
      /** The authenticator app only; the passkeys stay. As the last factor, a disable. */
      removeTotp: builder.mutation<void, LegacyReauthBody>({
        query: (body) => ({ method: 'POST', url: '/admin/mfa/totp/remove', data: body }),
        invalidatesTags: ['Mfa', 'MfaNotices', 'TrustedDevices', 'Passkeys'],
      }),
      getMfaNotices: builder.query<Notices.Response['data'], void>({
        query: () => ({ method: 'GET', url: '/admin/mfa/notices' }),
        transformResponse(res: Notices.Response) {
          return res.data;
        },
        providesTags: ['MfaNotices'],
      }),
      /** The profile's history. Shares the `MfaNotices` tag, so everything that adds or clears a
       * notice refreshes it too. */
      getMfaRecentEvents: builder.query<RecentEvents.Response['data'], void>({
        query: () => ({ method: 'GET', url: '/admin/mfa/events' }),
        transformResponse(res: RecentEvents.Response) {
          return res.data;
        },
        providesTags: ['MfaNotices'],
      }),
      markMfaNoticesSeen: builder.mutation<void, MarkNoticesSeen.Request['body']>({
        query: (body) => ({ method: 'POST', url: '/admin/mfa/notices/seen', data: body }),
        invalidatesTags: ['MfaNotices'],
      }),
      /** The `User` tag makes the edit page re-read `mfaLockedAt`/`mfaGraceUntil` without a reload. */
      unlockUserMfa: builder.mutation<void, UnlockUser.Params & LegacyReauthBody>({
        query: ({ id, ...credentials }) => ({
          method: 'POST',
          url: `/admin/mfa/users/${id}/unlock`,
          data: credentials,
        }),
        invalidatesTags: (_res, _err, { id }) => [{ type: 'User', id }],
      }),
      /** Both device tags too, because the reset clears trusted devices and passkeys with the factor. */
      resetUserMfa: builder.mutation<void, ResetUser.Params & LegacyReauthBody>({
        query: ({ id, ...credentials }) => ({
          method: 'POST',
          url: `/admin/mfa/users/${id}/reset`,
          data: credentials,
        }),
        invalidatesTags: (_res, _err, { id }) => [
          { type: 'User', id },
          { type: 'UserTrustedDevices', id },
          { type: 'UserPasskeys', id },
        ],
      }),
      /** The server marks `current` by hashing the httpOnly cookie; nothing here sees the token. */
      getTrustedDevices: builder.query<ListTrustedDevices.Response['data'], void>({
        query: () => ({ method: 'GET', url: '/admin/mfa/trusted-devices' }),
        transformResponse(res: ListTrustedDevices.Response) {
          return res.data;
        },
        providesTags: ['TrustedDevices'],
      }),
      revokeTrustedDevice: builder.mutation<void, RevokeTrustedDevice.Params>({
        query: ({ id }) => ({ method: 'DELETE', url: `/admin/mfa/trusted-devices/${id}` }),
        invalidatesTags: ['TrustedDevices', 'MfaNotices'],
      }),
      revokeAllTrustedDevices: builder.mutation<void, void>({
        query: () => ({ method: 'DELETE', url: '/admin/mfa/trusted-devices' }),
        invalidatesTags: ['TrustedDevices', 'MfaNotices'],
      }),
      getUserTrustedDevices: builder.query<
        ListUserTrustedDevices.Response['data'],
        ListUserTrustedDevices.Params
      >({
        query: ({ id }) => ({ method: 'GET', url: `/admin/mfa/users/${id}/trusted-devices` }),
        transformResponse(res: ListUserTrustedDevices.Response) {
          return res.data;
        },
        providesTags: (_res, _err, { id }) => [{ type: 'UserTrustedDevices', id }],
      }),
      /** Also `TrustedDevices`: an administrator may be on their own user page, which must refresh
       * their profile list too. */
      revokeUserTrustedDevices: builder.mutation<void, RevokeUserTrustedDevices.Params>({
        query: ({ id }) => ({ method: 'DELETE', url: `/admin/mfa/users/${id}/trusted-devices` }),
        invalidatesTags: (_res, _err, { id }) => [
          { type: 'UserTrustedDevices', id },
          'TrustedDevices',
        ],
      }),
      /** An empty list, not a 404, while the policy is off, so the profile shows its empty state rather
       * than a failure. */
      getPasskeys: builder.query<ListPasskeys.Response['data'], void>({
        query: () => ({ method: 'GET', url: '/admin/mfa/passkeys' }),
        transformResponse(res: ListPasskeys.Response) {
          return res.data;
        },
        providesTags: ['Passkeys'],
      }),
      /** A mutation, not a query: it mints the single-use ceremony and charges a password and live
       * code, so it must never be cached, deduplicated or refetched. */
      passkeyRegistrationOptions: builder.mutation<
        PasskeyRegistrationOptions.Response['data'],
        LegacyReauthBody
      >({
        query: (body) => ({ method: 'POST', url: '/admin/mfa/passkeys/options', data: body }),
        transformResponse(res: PasskeyRegistrationOptions.Response) {
          return res.data;
        },
      }),
      /** Not `TrustedDevices`: registering a passkey revokes no trust, only a *replacement* does.
       * `Mfa`, because `/mfa/me` counts the account's passkeys. */
      registerPasskey: builder.mutation<
        RegisterPasskey.Response['data'],
        RegisterPasskey.Request['body']
      >({
        query: (body) => ({ method: 'POST', url: '/admin/mfa/passkeys', data: body }),
        transformResponse(res: RegisterPasskey.Response) {
          return res.data;
        },
        invalidatesTags: ['Mfa', 'Passkeys', 'MfaNotices'],
      }),
      /** Costs the password and a live code, exactly as registering one does. Removing the last
       * factor is a disable, so the status and trusted devices refresh too. */
      deletePasskey: builder.mutation<void, DeletePasskey.Request['body'] & LegacyReauthBody>({
        query: (body) => ({
          method: 'POST',
          url: '/admin/mfa/passkeys/remove',
          data: body,
        }),
        invalidatesTags: ['Mfa', 'Passkeys', 'MfaNotices', 'TrustedDevices'],
      }),
      /** A count only, never an inventory of somebody's hardware. */
      getUserPasskeys: builder.query<ListUserPasskeys.Response['data'], ListUserPasskeys.Params>({
        query: ({ id }) => ({ method: 'GET', url: `/admin/mfa/users/${id}/passkeys` }),
        transformResponse(res: ListUserPasskeys.Response) {
          return res.data;
        },
        providesTags: (_res, _err, { id }) => [{ type: 'UserPasskeys', id }],
      }),
      /** Both passkey tags, as `revokeUserTrustedDevices` does: an administrator may be on their own
       * user page. */
      /** POST with a body, not DELETE: it carries the administrator's own credentials. */
      deleteUserPasskeys: builder.mutation<void, DeleteUserPasskeys.Params & LegacyReauthBody>({
        query: ({ id, ...credentials }) => ({
          method: 'POST',
          url: `/admin/mfa/users/${id}/passkeys/remove`,
          data: credentials,
        }),
        invalidatesTags: (_res, _err, { id }) => [
          { type: 'UserPasskeys', id },
          // The user's factors, on the edit page and in the list
          { type: 'User', id },
          'Mfa',
          'Passkeys',
          'MfaNotices',
        ],
      }),
    }),
    overrideExisting: false,
  });

const {
  useGetMfaStatusQuery,
  useEnrolMfaMutation,
  useVerifyMfaEnrolmentMutation,
  useRegenerateRecoveryCodesMutation,
  useAcknowledgeRecoveryCodesMutation,
  useDisableMfaMutation,
  useRemoveTotpMutation,
  useGetMfaNoticesQuery,
  useGetMfaRecentEventsQuery,
  useMarkMfaNoticesSeenMutation,
  useResetUserMfaMutation,
  useUnlockUserMfaMutation,
  useGetTrustedDevicesQuery,
  useRevokeTrustedDeviceMutation,
  useRevokeAllTrustedDevicesMutation,
  useGetUserTrustedDevicesQuery,
  useRevokeUserTrustedDevicesMutation,
  useGetPasskeysQuery,
  usePasskeyRegistrationOptionsMutation,
  useRegisterPasskeyMutation,
  useDeletePasskeyMutation,
  useGetUserPasskeysQuery,
  useDeleteUserPasskeysMutation,
} = mfaService;

export {
  useGetMfaStatusQuery,
  useEnrolMfaMutation,
  useVerifyMfaEnrolmentMutation,
  useRegenerateRecoveryCodesMutation,
  useAcknowledgeRecoveryCodesMutation,
  useDisableMfaMutation,
  useRemoveTotpMutation,
  useGetMfaNoticesQuery,
  useGetMfaRecentEventsQuery,
  useMarkMfaNoticesSeenMutation,
  useResetUserMfaMutation,
  useUnlockUserMfaMutation,
  useGetTrustedDevicesQuery,
  useRevokeTrustedDeviceMutation,
  useRevokeAllTrustedDevicesMutation,
  useGetUserTrustedDevicesQuery,
  useRevokeUserTrustedDevicesMutation,
  useGetPasskeysQuery,
  usePasskeyRegistrationOptionsMutation,
  useRegisterPasskeyMutation,
  useDeletePasskeyMutation,
  useGetUserPasskeysQuery,
  useDeleteUserPasskeysMutation,
};
