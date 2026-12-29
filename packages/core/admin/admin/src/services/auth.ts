import { ProvidersOptions } from '../../../shared/contracts/admin';
import {
  type AccessTokenExchange,
  type Login,
  type LoginMfa,
  type LoginOrMfaChallenge,
  type MfaChallengeResponse,
  type ResetPassword,
  type ResetPasswordOrMfaChallenge,
  type RegisterAdmin,
  type Register,
  type RegistrationInfo,
  ForgotPassword,
} from '../../../shared/contracts/authentication';
import {
  REAUTH_HEADER,
  type MfaWebauthnLogin,
  type MfaWebauthnOptions,
} from '../../../shared/contracts/mfa';
import { Check } from '../../../shared/contracts/permissions';
import { GetProviders, IsSSOLocked } from '../../../shared/contracts/providers';
import {
  type GetSessions,
  type DeleteSession,
  type DeleteAllSessions,
} from '../../../shared/contracts/sessions';
import { type GetOwnPermissions, type GetMe, type UpdateMe } from '../../../shared/contracts/users';

import { adminApi } from './api';

const authService = adminApi
  .enhanceEndpoints({
    addTagTypes: ['User', 'Me', 'ProvidersOptions', 'Sessions'],
  })
  .injectEndpoints({
    endpoints: (builder) => ({
      /**
       * ME
       */
      getMe: builder.query<GetMe.Response['data'], void>({
        query: () => ({
          method: 'GET',
          url: '/admin/users/me',
        }),
        transformResponse(res: GetMe.Response) {
          return res.data;
        },
        providesTags: (res) => (res ? ['Me', { type: 'User', id: res.id }] : ['Me']),
      }),
      getMyPermissions: builder.query<GetOwnPermissions.Response['data'], void>({
        query: () => ({
          method: 'GET',
          url: '/admin/users/me/permissions',
        }),
        transformResponse(res: GetOwnPermissions.Response) {
          return res.data;
        },
      }),
      /** `reauthToken`: a step-up for `users.me.credentials`, which an account with two-factor
       * authentication sends with an email or password change (besides `currentPassword`). */
      updateMe: builder.mutation<
        UpdateMe.Response['data'],
        UpdateMe.Request['body'] & { reauthToken?: string }
      >({
        query: ({ reauthToken, ...body }) => ({
          method: 'PUT',
          url: '/admin/users/me',
          data: body,
          ...(reauthToken ? { config: { headers: { [REAUTH_HEADER]: reauthToken } } } : {}),
        }),
        transformResponse(res: UpdateMe.Response) {
          return res.data;
        },
        invalidatesTags: ['Me'],
      }),
      /**
       * Sessions (active devices)
       */
      getActiveSessions: builder.query<GetSessions.Response['data'], void>({
        query: () => ({
          method: 'GET',
          url: '/admin/users/me/sessions',
        }),
        transformResponse(res: GetSessions.Response) {
          return res.data;
        },
        providesTags: ['Sessions'],
      }),
      revokeSession: builder.mutation<DeleteSession.Response['data'], string>({
        query: (sessionId) => ({
          method: 'DELETE',
          url: `/admin/users/me/sessions/${sessionId}`,
        }),
        invalidatesTags: ['Sessions'],
      }),
      revokeAllSessions: builder.mutation<
        DeleteAllSessions.Response['data'],
        { keepCurrent?: boolean } | void
      >({
        query: (body) => ({
          method: 'DELETE',
          url: '/admin/users/me/sessions',
          config: {
            params: body?.keepCurrent ? { keepCurrent: true } : {},
          },
        }),
        invalidatesTags: ['Sessions'],
      }),
      /**
       * Permissions
       */
      checkPermissions: builder.query<Check.Response, Check.Request['body']>({
        query: (permissions) => ({
          method: 'POST',
          url: '/admin/permissions/check',
          data: permissions,
        }),
      }),
      /**
       * Auth methods
       */
      login: builder.mutation<Login.Response['data'], Login.Request['body']>({
        query: (body) => ({
          method: 'POST',
          url: '/admin/login',
          data: body,
        }),
        transformResponse(res: Login.Response) {
          return res.data;
        },
        invalidatesTags: ['Me'],
      }),
      /**
       * `login` typed for what `/login` answers with the `unstableAdminMfa` future flag on: a
       * session, or a second-factor challenge. Kept apart so `login` keeps its published type.
       */
      loginOrMfaChallenge: builder.mutation<LoginOrMfaChallenge, Login.Request['body']>({
        query: (body) => ({
          method: 'POST',
          url: '/admin/login',
          data: body,
        }),
        transformResponse(res: Login.Response | MfaChallengeResponse) {
          // Both shapes pass through untouched: the MFA challenge carries no token or user to
          // transform, and the caller narrows on `mfaRequired` before treating it as a session.
          return res.data;
        },
        invalidatesTags: ['Me'],
      }),
      /** Completes a login that `/login` answered with `MfaChallengeResponse`. */
      loginMfa: builder.mutation<LoginMfa.Response['data'], LoginMfa.Request['body']>({
        query: (body) => ({
          method: 'POST',
          url: '/admin/login/mfa',
          data: body,
        }),
        transformResponse(res: LoginMfa.Response) {
          return res.data;
        },
        invalidatesTags: ['Me'],
      }),
      /**
       * Step one of the passkey login, beside `loginMfa` as an unauthenticated login endpoint. A
       * mutation because it writes the ceremony challenge server-side.
       */
      loginMfaWebauthnOptions: builder.mutation<
        MfaWebauthnOptions.Response['data'],
        MfaWebauthnOptions.Request['body']
      >({
        query: (body) => ({
          method: 'POST',
          url: '/admin/login/mfa/webauthn/options',
          data: body,
        }),
        transformResponse(res: MfaWebauthnOptions.Response) {
          return res.data;
        },
      }),
      /**
       * Step two: the assertion in exchange for a session. Same response shape as `loginMfa`, so
       * `features/Auth.tsx` persists its token through the identical code path.
       */
      loginMfaWebauthn: builder.mutation<
        MfaWebauthnLogin.Response['data'],
        MfaWebauthnLogin.Request['body']
      >({
        query: (body) => ({ method: 'POST', url: '/admin/login/mfa/webauthn', data: body }),
        transformResponse(res: MfaWebauthnLogin.Response) {
          return res.data;
        },
      }),
      logout: builder.mutation<void, { deviceId?: string } | void>({
        query: (body) => ({
          method: 'POST',
          url: '/admin/logout',
          data: body,
        }),
      }),
      resetPassword: builder.mutation<ResetPasswordOrMfaChallenge, ResetPassword.Request['body']>({
        query: (body) => ({
          method: 'POST',
          url: '/admin/reset-password',
          data: body,
        }),
        transformResponse(res: ResetPassword.Response | MfaChallengeResponse) {
          // Both shapes pass through untouched: the MFA challenge carries no token or user to
          // transform, and the caller narrows on `mfaRequired` before treating it as a session.
          return res.data;
        },
      }),
      accessTokenExchange: builder.mutation<
        AccessTokenExchange.Response['data'],
        AccessTokenExchange.Request['body']
      >({
        query: (body) => ({
          method: 'POST',
          url: '/admin/access-token',
          data: body,
        }),
        transformResponse(res: AccessTokenExchange.Response) {
          return res.data;
        },
      }),
      getRegistrationInfo: builder.query<
        RegistrationInfo.Response['data'],
        RegistrationInfo.Request['query']['registrationToken']
      >({
        query: (registrationToken) => ({
          url: '/admin/registration-info',
          method: 'GET',
          config: {
            params: {
              registrationToken,
            },
          },
        }),
        transformResponse(res: RegistrationInfo.Response) {
          return res.data;
        },
      }),
      registerAdmin: builder.mutation<
        RegisterAdmin.Response['data'],
        RegisterAdmin.Request['body']
      >({
        query: (body) => ({
          method: 'POST',
          url: '/admin/register-admin',
          data: body,
        }),
        transformResponse(res: RegisterAdmin.Response) {
          return res.data;
        },
      }),
      registerUser: builder.mutation<Register.Response['data'], Register.Request['body']>({
        query: (body) => ({
          method: 'POST',
          url: '/admin/register',
          data: body,
        }),
        transformResponse(res: Register.Response) {
          return res.data;
        },
      }),
      forgotPassword: builder.mutation<ForgotPassword.Response, ForgotPassword.Request['body']>({
        query: (body) => ({
          url: '/admin/forgot-password',
          method: 'POST',
          data: body,
        }),
      }),
      isSSOLocked: builder.query<IsSSOLocked.Response['data'], void>({
        query: () => ({
          url: '/admin/providers/isSSOLocked',
          method: 'GET',
        }),
        transformResponse(res: IsSSOLocked.Response) {
          return res.data;
        },
      }),
      getProviders: builder.query<GetProviders.Response, void>({
        query: () => ({
          url: '/admin/providers',
          method: 'GET',
        }),
      }),
      getProviderOptions: builder.query<ProvidersOptions.Response['data'], void>({
        query: () => ({
          url: '/admin/providers/options',
          method: 'GET',
        }),
        transformResponse(res: ProvidersOptions.Response) {
          return res.data;
        },
        providesTags: ['ProvidersOptions'],
      }),
      /** `reauthToken`: a step-up for `sso.providers.options.update`, which the server asks for
       * while two-factor authentication is on. */
      updateProviderOptions: builder.mutation<
        ProvidersOptions.Response['data'],
        ProvidersOptions.Request['body'] & { reauthToken?: string }
      >({
        query: ({ reauthToken, ...body }) => ({
          url: '/admin/providers/options',
          method: 'PUT',
          data: body,
          ...(reauthToken ? { config: { headers: { [REAUTH_HEADER]: reauthToken } } } : {}),
        }),
        transformResponse(res: ProvidersOptions.Response) {
          return res.data;
        },
        invalidatesTags: ['ProvidersOptions'],
      }),
    }),
    overrideExisting: true,
  });

const {
  useCheckPermissionsQuery,
  useLazyCheckPermissionsQuery,
  useGetMeQuery,
  useGetActiveSessionsQuery,
  useRevokeSessionMutation,
  useRevokeAllSessionsMutation,
  useLoginMutation,
  useLoginOrMfaChallengeMutation,
  useLoginMfaMutation,
  useLoginMfaWebauthnOptionsMutation,
  useLoginMfaWebauthnMutation,
  useAccessTokenExchangeMutation,
  useLogoutMutation,
  useUpdateMeMutation,
  useResetPasswordMutation,
  useRegisterAdminMutation,
  useRegisterUserMutation,
  useGetRegistrationInfoQuery,
  useForgotPasswordMutation,
  useGetMyPermissionsQuery,
  useIsSSOLockedQuery,
  useGetProvidersQuery,
  useGetProviderOptionsQuery,
  useUpdateProviderOptionsMutation,
} = authService;

export {
  authService,
  useCheckPermissionsQuery,
  useLazyCheckPermissionsQuery,
  useGetMeQuery,
  useGetActiveSessionsQuery,
  useRevokeSessionMutation,
  useRevokeAllSessionsMutation,
  useLoginMutation,
  useLoginOrMfaChallengeMutation,
  useLoginMfaMutation,
  useLoginMfaWebauthnOptionsMutation,
  useLoginMfaWebauthnMutation,
  useAccessTokenExchangeMutation,
  useLogoutMutation,
  useUpdateMeMutation,
  useResetPasswordMutation,
  useRegisterAdminMutation,
  useRegisterUserMutation,
  useGetRegistrationInfoQuery,
  useForgotPasswordMutation,
  useGetMyPermissionsQuery,
  useIsSSOLockedQuery,
  useGetProvidersQuery,
  useGetProviderOptionsQuery,
  useUpdateProviderOptionsMutation,
};
