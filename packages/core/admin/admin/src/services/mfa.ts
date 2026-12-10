import { REAUTH_HEADER } from '../../../shared/contracts/mfa';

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
  Reauth,
  ReauthOptions,
  RecentEvents,
  RegenerateRecoveryCodes,
  RegisterPasskey,
  RevokeTrustedDevice,
  RevokeUserTrustedDevices,
  ResetUser,
  UnlockUser,
  VerifyEnrolment,
} from '../../../shared/contracts/mfa';

/** A sensitive request carries a single-use step-up token from `POST /mfa/reauth`, obtained right
 * before it (see `useStepUp`). It travels in the `X-Strapi-Reauth` header, never in the body. */
interface StepUpArgs {
  reauthToken: string;
}

/** The request config that sends a step-up token. */
const stepUpConfig = (reauthToken: string) => ({ headers: { [REAUTH_HEADER]: reauthToken } });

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
      /** Never cached or deduplicated: each call spends the step-up token it is given. */
      reauthOptions: builder.mutation<ReauthOptions.Response['data'], void>({
        query: () => ({ method: 'POST', url: '/admin/mfa/reauth/options', data: {} }),
        transformResponse(res: ReauthOptions.Response) {
          return res.data;
        },
      }),
      /** Returns a step-up token for one action. Callers send it on the next request and drop it. */
      reauth: builder.mutation<Reauth.Response['data'], Reauth.Request['body']>({
        query: (body) => ({ method: 'POST', url: '/admin/mfa/reauth', data: body }),
        transformResponse(res: Reauth.Response) {
          return res.data;
        },
        // A factor step-up can spend a recovery code, which `/mfa/me` counts
        invalidatesTags: ['Mfa'],
      }),
      enrolMfa: builder.mutation<Enrol.Response['data'], StepUpArgs>({
        query: ({ reauthToken }) => ({
          method: 'POST',
          url: '/admin/mfa/enrol',
          data: {},
          config: stepUpConfig(reauthToken),
        }),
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
        StepUpArgs
      >({
        query: ({ reauthToken }) => ({
          method: 'POST',
          url: '/admin/mfa/recovery-codes',
          data: {},
          config: stepUpConfig(reauthToken),
        }),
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
      disableMfa: builder.mutation<void, StepUpArgs>({
        query: ({ reauthToken }) => ({
          method: 'POST',
          url: '/admin/mfa/disable',
          data: {},
          config: stepUpConfig(reauthToken),
        }),
        invalidatesTags: ['Mfa', 'MfaNotices', 'TrustedDevices', 'Passkeys'],
      }),
      /** The authenticator app only; the passkeys stay. As the last factor, a disable. */
      removeTotp: builder.mutation<void, StepUpArgs>({
        query: ({ reauthToken }) => ({
          method: 'POST',
          url: '/admin/mfa/totp/remove',
          data: {},
          config: stepUpConfig(reauthToken),
        }),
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
      unlockUserMfa: builder.mutation<void, UnlockUser.Params & StepUpArgs>({
        query: ({ id, reauthToken }) => ({
          method: 'POST',
          url: `/admin/mfa/users/${id}/unlock`,
          data: {},
          config: stepUpConfig(reauthToken),
        }),
        invalidatesTags: (_res, _err, { id }) => [{ type: 'User', id }],
      }),
      /** Both device tags too, because the reset clears trusted devices and passkeys with the factor. */
      resetUserMfa: builder.mutation<void, ResetUser.Params & StepUpArgs>({
        query: ({ id, reauthToken }) => ({
          method: 'POST',
          url: `/admin/mfa/users/${id}/reset`,
          data: {},
          config: stepUpConfig(reauthToken),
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
      /** A mutation, not a query: it mints the single-use ceremony, so it must never be cached,
       * deduplicated or refetched. It checks the `mfa.passkeys.add` step-up without spending it;
       * `registerPasskey` spends it. */
      passkeyRegistrationOptions: builder.mutation<
        PasskeyRegistrationOptions.Response['data'],
        StepUpArgs
      >({
        query: ({ reauthToken }) => ({
          method: 'POST',
          url: '/admin/mfa/passkeys/options',
          data: {},
          config: stepUpConfig(reauthToken),
        }),
        transformResponse(res: PasskeyRegistrationOptions.Response) {
          return res.data;
        },
      }),
      /** Not `TrustedDevices`: registering a passkey revokes no trust, only a *replacement* does.
       * `Mfa`, because `/mfa/me` counts the account's passkeys. */
      registerPasskey: builder.mutation<
        RegisterPasskey.Response['data'],
        RegisterPasskey.Request['body'] & StepUpArgs
      >({
        query: ({ reauthToken, ...body }) => ({
          method: 'POST',
          url: '/admin/mfa/passkeys',
          data: body,
          config: stepUpConfig(reauthToken),
        }),
        transformResponse(res: RegisterPasskey.Response) {
          return res.data;
        },
        invalidatesTags: ['Mfa', 'Passkeys', 'MfaNotices'],
      }),
      /** Costs a step-up, exactly as registering one does. Removing the last factor is a disable,
       * so the status and trusted devices refresh too. */
      deletePasskey: builder.mutation<void, DeletePasskey.Request['body'] & StepUpArgs>({
        query: ({ reauthToken, ...body }) => ({
          method: 'POST',
          url: '/admin/mfa/passkeys/remove',
          data: body,
          config: stepUpConfig(reauthToken),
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
      deleteUserPasskeys: builder.mutation<void, DeleteUserPasskeys.Params & StepUpArgs>({
        query: ({ id, reauthToken }) => ({
          method: 'POST',
          url: `/admin/mfa/users/${id}/passkeys/remove`,
          data: {},
          config: stepUpConfig(reauthToken),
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
  useReauthOptionsMutation,
  useReauthMutation,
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
  stepUpConfig,
  useGetMfaStatusQuery,
  useReauthOptionsMutation,
  useReauthMutation,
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
export type { StepUpArgs };
