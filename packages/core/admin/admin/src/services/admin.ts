import {
  type TelemetryProperties,
  type Init,
  type Information,
  type GetProjectSettings,
  type UpdateProjectSettings,
  type Plugins,
  type GetLicenseLimitInformation,
  GetGuidedTourMeta,
  type DebugDump,
} from '../../../shared/contracts/admin';
import { prefixFileUrlWithBackendUrl } from '../utils/urls';

import { adminApi } from './api';
import { authService } from './auth';

import type { Dispatch } from '../core/store/configure';
import type { AnyAction, ThunkDispatch } from '@reduxjs/toolkit';

interface ConfigurationLogo {
  custom?: {
    name?: string;
    url?: string;
  };
  default: string;
}

const admin = adminApi
  .enhanceEndpoints({
    addTagTypes: ['ProjectSettings', 'LicenseLimits', 'LicenseTrialTimeLeft'],
  })
  .injectEndpoints({
    endpoints: (builder) => ({
      init: builder.query<Init.Response['data'], void>({
        query: () => ({
          url: '/admin/init',
          method: 'GET',
        }),
        transformResponse(res: Init.Response) {
          return res.data;
        },
        providesTags: ['ProjectSettings'],
      }),
      information: builder.query<Information.Response['data'], void>({
        query: () => ({
          url: '/admin/information',
          method: 'GET',
        }),
        transformResponse(res: Information.Response) {
          return res.data;
        },
      }),
      telemetryProperties: builder.query<TelemetryProperties.Response['data'], void>({
        query: () => ({
          url: '/admin/telemetry-properties',
          method: 'GET',
          config: {
            validateStatus: (status: number) => status < 500,
          },
        }),
        transformResponse(res: TelemetryProperties.Response) {
          return res.data;
        },
      }),
      projectSettings: builder.query<
        { authLogo?: ConfigurationLogo['custom']; menuLogo?: ConfigurationLogo['custom'] },
        void
      >({
        query: () => ({
          url: '/admin/project-settings',
          method: 'GET',
        }),
        providesTags: ['ProjectSettings'],
        transformResponse(data: GetProjectSettings.Response) {
          return {
            authLogo: data.authLogo
              ? {
                  name: data.authLogo.name,
                  url: prefixFileUrlWithBackendUrl(data.authLogo.url),
                }
              : undefined,
            menuLogo: data.menuLogo
              ? {
                  name: data.menuLogo.name,
                  url: prefixFileUrlWithBackendUrl(data.menuLogo.url),
                }
              : undefined,
          };
        },
      }),
      updateProjectSettings: builder.mutation<UpdateProjectSettings.Response, FormData>({
        query: (data) => ({
          url: '/admin/project-settings',
          method: 'POST',
          data,
          config: {
            headers: {
              'Content-Type': 'multipart/form-data',
            },
          },
        }),
        invalidatesTags: ['ProjectSettings'],
      }),
      getPlugins: builder.query<Plugins.Response, void>({
        query: () => ({
          url: '/admin/plugins',
          method: 'GET',
        }),
      }),
      getLicenseLimits: builder.query<GetLicenseLimitInformation.Response, void>({
        query: () => ({
          url: '/admin/license-limit-information',
          method: 'GET',
        }),
        providesTags: ['LicenseLimits'],
      }),
      getLicenseTrialTimeLeft: builder.query<{ trialEndsAt: string }, void>({
        query: () => ({
          url: '/admin/license-trial-time-left',
          method: 'GET',
        }),
        providesTags: ['LicenseTrialTimeLeft'],
      }),
      getGuidedTourMeta: builder.query<GetGuidedTourMeta.Response, void>({
        query: () => ({
          url: '/admin/guided-tour-meta',
          method: 'GET',
        }),
        providesTags: ['GuidedTourMeta'],
      }),
      getDebugDump: builder.query<DebugDump.Response['data'], void>({
        query: () => ({
          url: '/admin/debug-dump',
          method: 'GET',
        }),
        transformResponse(res: DebugDump.Response) {
          return res.data;
        },
      }),
    }),
    overrideExisting: false,
  });

type AdminApiState = Parameters<ReturnType<typeof admin.endpoints.init.select>>[0];
type AdminThunkDispatch = ThunkDispatch<AdminApiState, unknown, AnyAction>;

/**
 * Clear data cached for the previous admin while retaining `/admin/init`.
 *
 * AuthPage uses `init.hasAdmin` to route first-admin registration. Refetching
 * it immediately after registration observes the newly created admin and can
 * redirect away before the registration flow reaches `/usecase`.
 */
const resetAdminApiState = (dispatch: Dispatch): void => {
  (dispatch as AdminThunkDispatch)((thunkDispatch, getState) => {
    const init = admin.endpoints.init.select()(getState()).data;

    thunkDispatch(adminApi.util.resetApiState());

    if (init) {
      thunkDispatch(admin.util.upsertQueryData('init', undefined, init));
    }
  });
};

type AuthApiState = Parameters<ReturnType<typeof authService.endpoints.getMe.select>>[0];
type AuthThunkDispatch = ThunkDispatch<AuthApiState, unknown, AnyAction>;

const REFETCH = { subscribe: false, forceRefetch: true } as const;

/**
 * Clear the data cached for the admin's current context, such as a plugin's space, without the
 * loading screen. The queries the admin layout waits on (init, information, the current user and
 * their permissions) keep their last value while they refetch; every other query starts again.
 * The user stays the same: when it changes, use `resetAdminApiState`.
 */
const clearAdminApiCache = (dispatch: Dispatch): void => {
  const adminDispatch = dispatch as AdminThunkDispatch;
  const authDispatch = dispatch as AuthThunkDispatch;

  const adminState = adminDispatch((_, getState) => getState());
  const authState = authDispatch((_, getState) => getState());
  const init = admin.endpoints.init.select()(adminState).data;
  const information = admin.endpoints.information.select()(adminState).data;
  const user = authService.endpoints.getMe.select()(authState).data;
  const permissions = authService.endpoints.getMyPermissions.select()(authState).data;

  dispatch(adminApi.util.resetApiState());

  /**
   * Restore each value, then refetch it once the restore has landed. The restore creates the
   * cache entry: an unsubscribed refetch started before it would have no entry, and its answer
   * would be dropped. Until the restore lands (a few microtasks), mounted hooks keep their last
   * value. If a refetch fails, the query keeps the restored value and gets the error.
   */
  if (init) {
    void adminDispatch(admin.util.upsertQueryData('init', undefined, init)).then(() =>
      adminDispatch(admin.endpoints.init.initiate(undefined, REFETCH))
    );
  }

  if (information) {
    void adminDispatch(admin.util.upsertQueryData('information', undefined, information)).then(() =>
      adminDispatch(admin.endpoints.information.initiate(undefined, REFETCH))
    );
  }

  if (user) {
    void authDispatch(authService.util.upsertQueryData('getMe', undefined, user)).then(() =>
      authDispatch(authService.endpoints.getMe.initiate(undefined, REFETCH))
    );
  }

  if (permissions) {
    void authDispatch(
      authService.util.upsertQueryData('getMyPermissions', undefined, permissions)
    ).then(() => authDispatch(authService.endpoints.getMyPermissions.initiate(undefined, REFETCH)));
  }
};

const {
  useInitQuery,
  useTelemetryPropertiesQuery,
  useInformationQuery,
  useProjectSettingsQuery,
  useUpdateProjectSettingsMutation,
  useGetPluginsQuery,
  useGetLicenseLimitsQuery,
  useGetLicenseTrialTimeLeftQuery,
  useGetGuidedTourMetaQuery,
  useLazyGetDebugDumpQuery,
} = admin;

export {
  useInitQuery,
  useTelemetryPropertiesQuery,
  useInformationQuery,
  useProjectSettingsQuery,
  useUpdateProjectSettingsMutation,
  useGetPluginsQuery,
  useGetLicenseLimitsQuery,
  useGetLicenseTrialTimeLeftQuery,
  useGetGuidedTourMetaQuery,
  useLazyGetDebugDumpQuery,
  resetAdminApiState,
  clearAdminApiCache,
};

export type { ConfigurationLogo };
