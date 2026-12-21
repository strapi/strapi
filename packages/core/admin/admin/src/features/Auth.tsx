import * as React from 'react';

import { Dialog } from '@strapi/design-system';
import { useIntl, type MessageDescriptor } from 'react-intl';
import { useLocation, useNavigate } from 'react-router-dom';

import {
  Login,
  type LoginMfa,
  type MfaChallengeResponse,
} from '../../../shared/contracts/authentication';
import { type MfaWebauthnLogin } from '../../../shared/contracts/mfa';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { createContext } from '../components/Context';
import { useTypedDispatch, useTypedSelector, useTypedStore } from '../core/store/hooks';
import { useStrapiApp } from '../features/StrapiApp';
import { useQueryParams } from '../hooks/useQueryParams';
import { useSessionKeepalive } from '../hooks/useSessionKeepalive';
import { getLoginSearch } from '../pages/Auth/utils';
import { getStoredToken, logout as logoutAction, setLocale, setToken } from '../reducer';
import { resetAdminApiState } from '../services/admin';
import { adminApi } from '../services/api';
import {
  useGetMeQuery,
  useGetMyPermissionsQuery,
  useLazyCheckPermissionsQuery,
  useLoginMfaMutation,
  useLoginMfaWebauthnMutation,
  useLoginMutation,
  useLoginOrMfaChallengeMutation,
  useLogoutMutation,
} from '../services/auth';
import { normalizeAdminLocale } from '../translations/normalizeAdminLocale';
import { subscribeToAdminSessionChanges } from '../utils/adminSessionSync';
import { getOrCreateDeviceId } from '../utils/deviceId';
import { establishAdminSession } from '../utils/establishAdminSession';
import {
  attemptTokenRefresh,
  getFetchClient,
  resetSessionExpiredNotification,
  setOnSessionExpired,
  setOnTokenUpdate,
} from '../utils/getFetchClient';
import { hasUnsavedChanges } from '../utils/unsavedChangesRegistry';

import { useNotification } from './Notifications';

import type {
  Permission as PermissionContract,
  SanitizedAdminUser,
} from '../../../shared/contracts/shared';

const EMPTY_DEFAULT_PERMISSIONS: NonNullable<AuthProviderProps['_defaultPermissions']> = [];

interface Permission
  extends
    Pick<PermissionContract, 'action' | 'subject'>,
    Partial<Omit<PermissionContract, 'action' | 'subject'>> {}

interface User
  extends
    Pick<SanitizedAdminUser, 'email' | 'firstname' | 'lastname' | 'username' | 'roles'>,
    Partial<Omit<SanitizedAdminUser, 'email' | 'firstname' | 'lastname' | 'username' | 'roles'>> {}

type AdminUserRef = Pick<User, 'id' | 'email'> | null;
type AdminUserId = string | number | undefined;

/**
 * Which admin is signed in. Id wins, and email covers a profile that has no id
 * yet. Session-switch guards compare this, so they have to share one definition.
 */
const getAdminUserId = (user?: AdminUserRef): AdminUserId => user?.id ?? user?.email;

/** A `/login` answer that is a second-factor challenge rather than a session. */
const isMfaChallenge = (data: object): data is MfaChallengeResponse['data'] =>
  'mfaRequired' in data && (data as { mfaRequired?: unknown }).mfaRequired === true;

interface AuthContextValue {
  login: (
    body: Login.Request['body'] & { rememberMe: boolean }
  ) => Promise<Awaited<ReturnType<ReturnType<typeof useLoginMutation>[0]>>>;
  logout: () => Promise<void>;
  /**
   * @alpha
   * @description given a list of permissions, this function checks
   * those against the current user's permissions or those passed as
   * the second argument, if the user has those permissions the complete
   * permission object form the API is returned. Therefore, if the list is
   * empty, the user does not have any of those permissions.
   */
  checkUserHasPermissions: (
    permissions?: Array<Pick<Permission, 'action'> & Partial<Omit<Permission, 'action'>>>,
    passedPermissions?: Permission[],
    rawQueryContext?: string
  ) => Promise<Permission[]>;
  isLoading: boolean;
  /**
   * @internal `true` while the permissions are requested again, for example after
   * `unstable_useClearAdminCache`: `permissions` still holds the previous ones.
   */
  isFetchingPermissions: boolean;
  permissions: Permission[];
  refetchPermissions: () => Promise<void>;
  token: string | null;
  user?: User;
}

/**
 * ensure the Auth context never exposes a non-function for checkUserHasPermissions.
 * When this is undefined (e.g. context timing in production builds), consumers would throw
 * "p is not a function" / "checkUserHasPermissions is not a function". By always passing
 * a function here, all current and future consumers are protected without per-call-site guards.
 *
 * When would the fallback run? Only if the real checkUserHasPermissions were ever undefined
 * when we pass to the Provider (e.g. a rare timing/build edge case). In normal runs it is
 * always defined (useCallback), so the real function is passed and behavior is unchanged.
 *
 * If the fallback ever did run: it returns [] so consumers (which use .length > 0) treat it
 * as "no permission" for that render—under-permissive. On the next AuthProvider re-render we
 * pass the real function again, so the context updates and the view corrects quickly.
 * @see https://github.com/strapi/strapi/issues/24384
 */
const NOOP_CHECK_USER_HAS_PERMISSIONS: AuthContextValue['checkUserHasPermissions'] = async () => [];

const [Provider, useAuth] = createContext<AuthContextValue>('Auth');

/**
 * @internal The second-factor login (future flag `unstableAdminMfa`), for the login and
 * challenge pages. A context of its own, so the published `AuthContextValue` is unchanged.
 */
interface MfaLoginContextValue {
  /** `login`, with what `/login` answers with the feature on: a session, or an
   * `MfaChallengeResponse` (narrow on `'mfaRequired' in data`). */
  loginOrMfaChallenge: (
    body: Login.Request['body'] & { rememberMe: boolean }
  ) => Promise<Awaited<ReturnType<ReturnType<typeof useLoginOrMfaChallengeMutation>[0]>>>;
  /** Persists the session token exactly as `login` does. The trust `trustDevice` asks for arrives
   * as an httpOnly cookie the panel never sees. */
  loginMfa: (
    body: Pick<LoginMfa.Request['body'], 'challengeToken' | 'code' | 'trustDevice'> & {
      rememberMe: boolean;
    }
  ) => Promise<Awaited<ReturnType<ReturnType<typeof useLoginMfaMutation>[0]>>>;
  /** Satisfies the same challenge with a passkey assertion instead of a code. */
  loginMfaWebauthn: (
    body: Pick<MfaWebauthnLogin.Request['body'], 'challengeToken' | 'assertion' | 'trustDevice'> & {
      rememberMe: boolean;
    }
  ) => Promise<Awaited<ReturnType<ReturnType<typeof useLoginMfaWebauthnMutation>[0]>>>;
}

const [MfaLoginProvider, useMfaLogin] = createContext<MfaLoginContextValue>('MfaLogin');

interface AuthProviderProps {
  children: React.ReactNode;
  /**
   * @internal could be removed at any time.
   */
  _defaultPermissions?: Permission[];

  // NOTE: this is used for testing purposed only
  _disableRenewToken?: boolean;
}

const STORAGE_KEYS = {
  TOKEN: 'jwtToken',
  STATUS: 'isLoggedIn',
};

/**
 * Why the session is ending.
 * - `voluntary`: explicit user logout — cancelable when there are unsaved edits.
 * - `session-dead`: server rejected the refresh (idle/max session window elapsed)
 *   — forced; Cancel / dismiss still clears client state.
 *
 * Short-lived access-token expiry is NOT a logout reason: idle tabs leave the
 * stale token in place and the next request refreshes (or hits session-dead).
 */
type LogoutReason = 'voluntary' | 'session-dead';

const isForcedLogout = (reason: LogoutReason) => reason === 'session-dead';

/**
 * Copy for the unsaved-changes prompt. A server-confirmed dead session needs to
 * say *why* the dialog appeared, otherwise it reads as the usual navigation
 * blocker and users confirm straight through it.
 */
const LOGOUT_PROMPTS = {
  voluntary: {
    title: undefined,
    body: {
      id: 'global.prompt.unsaved',
      defaultMessage: 'You have unsaved changes, are you sure you want to leave?',
    },
  },
  'session-dead': {
    title: {
      id: 'app.session.ended.title',
      defaultMessage: 'Session ended',
    },
    body: {
      id: 'app.session.ended.unsaved',
      defaultMessage:
        "Your session has ended and can't be resumed. Your unsaved changes will be lost when you log out.",
    },
  },
} satisfies Record<LogoutReason, { title?: MessageDescriptor; body: MessageDescriptor }>;

const SERVER_LOGOUT_FAILED = {
  id: 'app.session.logout.server-failed',
  defaultMessage: 'You are signed out of this browser, but the server could not end your session.',
} satisfies MessageDescriptor;

/** A 5xx from the server, as opposed to a refused request or a network failure. */
const isServerError = (error: unknown): boolean => {
  const status = (error as { status?: unknown } | undefined)?.status;
  return typeof status === 'number' && status >= 500;
};

const REPLACED_SESSION_UNSAVED = {
  id: 'app.session.replaced.unsaved',
  defaultMessage:
    'You logged in as another admin in a different tab. Unsaved changes were discarded.',
} satisfies MessageDescriptor;

const AuthProvider = ({
  children,
  _defaultPermissions = EMPTY_DEFAULT_PERMISSIONS,
  _disableRenewToken = false,
}: AuthProviderProps) => {
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const dispatch = useTypedDispatch();
  const store = useTypedStore();
  const runRbacMiddleware = useStrapiApp('AuthProvider', (state) => state.rbac.run);
  const location = useLocation();
  const [{ rawQuery }] = useQueryParams();

  const locationRef = React.useRef(location);

  // Update ref without causing re-render
  React.useEffect(() => {
    locationRef.current = location;
  }, [location]);

  const token = useTypedSelector((state) => state.admin_app.token ?? null);

  const {
    data: user,
    isLoading: isLoadingUser,
    isError: isUserError,
  } = useGetMeQuery(undefined, {
    /**
     * If there's no token, we don't try to fetch
     * the user data because it will fail.
     */
    skip: !token,
  });

  const {
    data: userPermissions = _defaultPermissions,
    refetch,
    isUninitialized,
    isLoading: isLoadingPermissions,
    isFetching: isFetchingPermissions,
  } = useGetMyPermissionsQuery(undefined, {
    skip: !token,
  });

  const navigate = useNavigate();

  const [loginMutation] = useLoginMutation();
  const [loginOrMfaChallengeMutation] = useLoginOrMfaChallengeMutation();
  const [loginMfaMutation] = useLoginMfaMutation();
  const [loginMfaWebauthnMutation] = useLoginMfaWebauthnMutation();
  const [logoutMutation] = useLogoutMutation();

  const pendingLogoutRef = React.useRef<(() => void) | null>(null);
  const logoutGuardOpenRef = React.useRef(false);
  const logoutGuardReasonRef = React.useRef<LogoutReason>('voluntary');
  const [isSessionLogoutDialogOpen, setIsSessionLogoutDialogOpen] = React.useState(false);
  const [sessionLogoutReason, setSessionLogoutReason] = React.useState<LogoutReason>('voluntary');

  /**
   * Prompt before discarding unsaved edits, then run `logoutFn`.
   *
   * - `voluntary`: Cancel leaves the user logged in (server session intact).
   * - `session-dead`: the session is already unusable — Cancel (or dismiss)
   *   still runs `logoutFn` so the client cannot keep a stale token. While the
   *   dialog is open, a later `session-dead` request upgrades the pending action.
   */
  const runLogoutWithGuard = React.useCallback(
    (logoutFn: () => void, reason: LogoutReason = 'voluntary') => {
      if (logoutGuardOpenRef.current) {
        pendingLogoutRef.current = logoutFn;
        if (isForcedLogout(reason)) {
          logoutGuardReasonRef.current = reason;
          setSessionLogoutReason(reason);
        }
        return;
      }

      if (!hasUnsavedChanges()) {
        logoutFn();
        return;
      }

      logoutGuardOpenRef.current = true;
      logoutGuardReasonRef.current = reason;
      pendingLogoutRef.current = logoutFn;
      setSessionLogoutReason(reason);
      setIsSessionLogoutDialogOpen(true);
    },
    []
  );

  /**
   * `returnHere`: the session ended under the user (expired, revoked, logged out in
   * another tab), so logging in again should bring them back to the page they were on,
   * as `PrivateRoute` does for visitors without a token. A deliberate logout does not.
   */
  const performGlobalLogout = React.useCallback(
    (returnHere = false) => {
      void (async () => {
        try {
          const { post } = getFetchClient();
          await post('/admin/logout');
        } catch {
          // The session may already be invalid.
        }
      })();

      dispatch(adminApi.util.resetApiState());
      dispatch(logoutAction());
      const { pathname, search } = locationRef.current;
      navigate({
        pathname: '/auth/login',
        search: returnHere ? getLoginSearch(pathname, search) : '',
      });
    },
    [dispatch, navigate]
  );

  const clearStateAndLogout = React.useCallback(() => {
    runLogoutWithGuard(() => performGlobalLogout(true), 'session-dead');
  }, [performGlobalLogout, runLogoutWithGuard]);

  const handleSessionDead = React.useCallback(
    (expiredToken?: string | null) => {
      // Requests send the shared token, which can be ahead of this tab's Redux
      // copy after another tab refreshes. A rejected credential is still current
      // when it matches either one; ignoring it records the token as already
      // handled and later 401s never log the tab out.
      const currentToken = store.getState().admin_app.token ?? null;
      const storedToken = getStoredToken();

      // Already signed out, by this tab or another one: a request from the old session that
      // fails now has no session left to end. Logging out again would reset the login page and
      // the API state while the next admin is signing in.
      if (currentToken === null && storedToken === null) {
        return;
      }

      if (
        expiredToken !== undefined &&
        expiredToken !== currentToken &&
        expiredToken !== storedToken
      ) {
        return;
      }

      clearStateAndLogout();
    },
    [clearStateAndLogout, store]
  );

  const handleConfirmSessionLogout = React.useCallback(() => {
    logoutGuardOpenRef.current = false;
    logoutGuardReasonRef.current = 'voluntary';
    setIsSessionLogoutDialogOpen(false);
    setSessionLogoutReason('voluntary');
    const logoutFn = pendingLogoutRef.current;
    pendingLogoutRef.current = null;
    logoutFn?.();
  }, []);

  const handleCancelSessionLogout = React.useCallback(() => {
    const forced = isForcedLogout(logoutGuardReasonRef.current);
    const logoutFn = pendingLogoutRef.current;
    logoutGuardOpenRef.current = false;
    logoutGuardReasonRef.current = 'voluntary';
    pendingLogoutRef.current = null;
    setIsSessionLogoutDialogOpen(false);
    setSessionLogoutReason('voluntary');
    // Forced paths: session is already dead — dismiss must still clear client state.
    if (forced) {
      logoutFn?.();
    }
  }, []);

  const handleSessionLogoutDialogOpenChange = React.useCallback(
    (open: boolean) => {
      if (!open) {
        handleCancelSessionLogout();
      }
    },
    [handleCancelSessionLogout]
  );

  const discardPendingLogout = React.useCallback(() => {
    logoutGuardOpenRef.current = false;
    logoutGuardReasonRef.current = 'voluntary';
    pendingLogoutRef.current = null;
    setIsSessionLogoutDialogOpen(false);
    setSessionLogoutReason('voluntary');
  }, []);

  const resyncToken = React.useCallback(
    (newToken: string) => {
      dispatch(setToken(newToken));
    },
    [dispatch]
  );

  /**
   * Track the timestamp of the user's last interaction. This is the activity
   * signal `useSessionKeepalive` uses to tell an active user (silently renew
   * their session) apart from a genuinely idle one (leave the stale access
   * token alone until the next request). Successful API calls don't refresh
   * the short-lived access token on their own, so without this an
   * actively-working user would hit a 401 the moment the token expires.
   */
  const lastActivityRef = React.useRef(Date.now());
  React.useEffect(() => {
    const markActivity = () => {
      lastActivityRef.current = Date.now();
    };
    const events = ['pointerdown', 'keydown', 'click', 'scroll', 'touchstart'];
    events.forEach((event) =>
      window.addEventListener(event, markActivity, { passive: true, capture: true })
    );

    return () => {
      events.forEach((event) => window.removeEventListener(event, markActivity, { capture: true }));
    };
  }, []);
  const getLastActivityAt = React.useCallback(() => lastActivityRef.current, []);

  /**
   * Silently rotate the refresh token and mint a new access token. Returns
   * `true` on success (the resulting `setToken` re-arms the renew timer) and
   * `false` when the server rejects it (session genuinely over).
   */
  const renewSession = React.useCallback(async () => {
    try {
      await attemptTokenRefresh();
      return true;
    } catch {
      return false;
    }
  }, []);

  React.useEffect(() => {
    if (user) {
      if (user.preferedLanguage) {
        dispatch(setLocale(normalizeAdminLocale(user.preferedLanguage)));
      }
    }
  }, [dispatch, user]);

  /**
   * Register a callback to update Redux state when the token is refreshed.
   * This ensures the app state stays in sync with the token stored in localStorage/cookies.
   */
  React.useEffect(() => {
    setOnTokenUpdate((newToken) => {
      dispatch(setToken(newToken));
    });

    return () => {
      setOnTokenUpdate(null);
    };
  }, [dispatch]);

  /**
   * Register the session-expired handler that the fetch layer / RTK baseQuery
   * call when the server rejects the refresh token. This is what redirects
   * the active tab to /auth/login on a 401, instead of leaving the user on
   * a stale page until they click something.
   */
  React.useEffect(() => {
    setOnSessionExpired(handleSessionDead);

    return () => {
      setOnSessionExpired(null);
    };
  }, [handleSessionDead]);

  /**
   * Session keepalive around access-token expiry. The timer fires per-tab; the
   * hook then either (1) re-syncs from a token another tab refreshed, (2)
   * silently renews when the user has been active, or (3) does nothing when
   * idle — leaving the stale access token in place so unsaved form state
   * survives until the next request refreshes it. A server-confirmed dead
   * session (renewal rejected) broadcasts globally via `onSessionDead`. See
   * `useSessionKeepalive` for the full rationale.
   */
  useSessionKeepalive({
    token,
    onSessionDead: handleSessionDead,
    getStoredToken,
    onResync: resyncToken,
    getLastActivityAt,
    renewSession,
    disabled: _disableRenewToken,
  });

  React.useEffect(() => {
    /**
     * This will log a user out of all tabs if they log out in one tab.
     */
    const handleUserStorageChange = (event: StorageEvent) => {
      if (event.key === STORAGE_KEYS.STATUS && event.newValue === null) {
        clearStateAndLogout();
      }
    };

    window.addEventListener('storage', handleUserStorageChange);

    return () => {
      window.removeEventListener('storage', handleUserStorageChange);
    };
  });

  /**
   * Another tab can replace the shared credential. Adopt the new token and
   * clear data cached for the previous admin before rendering that session.
   * Logout is handled by the `isLoggedIn` storage listener above.
   */
  const lastResetTokenRef = React.useRef<string | null>(null);
  const adminUserIdRef = React.useRef<AdminUserId>(undefined);
  const discardedEditsAdminIdRef = React.useRef<AdminUserId>(undefined);
  const adminUserId = getAdminUserId(user);
  adminUserIdRef.current = adminUserId;

  React.useEffect(() => {
    let disposed = false;

    const reconcileSharedSession = (forceReset: boolean = false) => {
      if (disposed) {
        return;
      }

      const nextToken = getStoredToken();
      if (!nextToken) {
        return;
      }

      const currentToken = store.getState().admin_app.token ?? null;
      if (currentToken === nextToken && !forceReset) {
        return;
      }

      // Broadcast and storage notices for one change arrive as separate tasks.
      // Resetting again for the token just adopted only repeats identity fetches.
      if (lastResetTokenRef.current === nextToken && currentToken === nextToken) {
        return;
      }

      // The new token's admin is unknown until their profile loads. Remember
      // unsaved edits so we can say they were discarded if the admin changes.
      if (hasUnsavedChanges() && adminUserIdRef.current !== undefined) {
        discardedEditsAdminIdRef.current = adminUserIdRef.current;
      }

      discardPendingLogout();
      resetSessionExpiredNotification();
      if (currentToken !== nextToken) {
        dispatch(setToken(nextToken));
      }
      resetAdminApiState(dispatch);
      lastResetTokenRef.current = nextToken;
    };

    const unsubscribe = subscribeToAdminSessionChanges(() => reconcileSharedSession(true));
    queueMicrotask(reconcileSharedSession);

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [discardPendingLogout, dispatch, store]);

  const login = React.useCallback<AuthContextValue['login']>(
    async ({ rememberMe, ...body }) => {
      const res = await loginMutation({ ...body, deviceId: getOrCreateDeviceId(), rememberMe });

      /**
       * There will always be a `data` key in the response
       * because if something fails, it will throw an error.
       *
       * With `unstableAdminMfa` on, an enrolled account gets a challenge instead, whatever the type
       * says: no token, so nothing is persisted. `loginOrMfaChallenge` is the typed way in.
       */
      if ('data' in res && !isMfaChallenge(res.data)) {
        const { token } = res.data;

        resetSessionExpiredNotification();
        establishAdminSession(dispatch, {
          token,
          persist: rememberMe,
        });
      }

      return res;
    },
    [dispatch, loginMutation]
  );

  const loginOrMfaChallenge = React.useCallback<MfaLoginContextValue['loginOrMfaChallenge']>(
    async ({ rememberMe, ...body }) => {
      const res = await loginOrMfaChallengeMutation({
        ...body,
        deviceId: getOrCreateDeviceId(),
        rememberMe,
      });

      // See `login`. An enrolled account has nothing to persist until `/login/mfa`.
      if ('data' in res && !isMfaChallenge(res.data)) {
        resetSessionExpiredNotification();
        establishAdminSession(dispatch, { token: res.data.token, persist: rememberMe });
      }

      return res;
    },
    [dispatch, loginOrMfaChallengeMutation]
  );

  const loginMfa = React.useCallback<MfaLoginContextValue['loginMfa']>(
    async ({ rememberMe, ...body }) => {
      const res = await loginMfaMutation({ ...body, deviceId: getOrCreateDeviceId(), rememberMe });

      if ('data' in res) {
        // As in `login`: this is where an enrolled account's session actually starts, so the
        // `sessionExpired` latch has to be re-armed here or the next expiry passes in silence.
        resetSessionExpiredNotification();
        establishAdminSession(dispatch, { token: res.data.token, persist: rememberMe });
      }

      return res;
    },
    [dispatch, loginMfaMutation]
  );

  const loginMfaWebauthn = React.useCallback<MfaLoginContextValue['loginMfaWebauthn']>(
    async ({ rememberMe, ...body }) => {
      const res = await loginMfaWebauthnMutation({
        ...body,
        deviceId: getOrCreateDeviceId(),
        rememberMe,
      });

      if ('data' in res) {
        // See `loginMfa`.
        resetSessionExpiredNotification();
        establishAdminSession(dispatch, { token: res.data.token, persist: rememberMe });
      }

      return res;
    },
    [dispatch, loginMfaWebauthnMutation]
  );

  /**
   * Explicit user logout. Confirm unsaved changes *before* `logoutMutation` so
   * Cancel leaves the server session and client token intact.
   */
  const logout = React.useCallback(async () => {
    runLogoutWithGuard(() => {
      void (async () => {
        try {
          const res = await logoutMutation({ deviceId: getOrCreateDeviceId() });
          // This browser signs out either way. A server error means the session could not be
          // ended on the server, so the admin is told rather than shown a clean sign-out.
          if ('error' in res && isServerError(res.error)) {
            toggleNotification({
              type: 'warning',
              message: formatMessage(SERVER_LOGOUT_FAILED),
            });
          }
        } catch {
          // The session may already be invalid.
        }
        performGlobalLogout();
      })();
    });
  }, [formatMessage, logoutMutation, performGlobalLogout, runLogoutWithGuard, toggleNotification]);

  const refetchPermissions = React.useCallback(async () => {
    if (!isUninitialized) {
      await refetch();
    }
  }, [isUninitialized, refetch]);

  const [checkPermissions] = useLazyCheckPermissionsQuery();
  const checkUserHasPermissions: AuthContextValue['checkUserHasPermissions'] = React.useCallback(
    async (
      permissions,
      passedPermissions,
      // TODO:
      // Here we have parameterised checkUserHasPermissions in order to pass
      // query context from elsewhere in the application.
      // See packages/core/content-manager/admin/src/features/DocumentRBAC.tsx

      // This is in order to calculate permissions on accurate query params.
      // We should be able to rely on the query params in this provider
      // If we need to pass additional context to the RBAC middleware
      // we should define a better context type.
      rawQueryContext
    ) => {
      /**
       * If there's no permissions to check, then we allow it to
       * pass to preserve existing behaviours.
       *
       * TODO: should we review this? it feels more dangerous than useful.
       */
      if (!permissions || permissions.length === 0) {
        return [{ action: '', subject: '' }];
      }

      /**
       * Given the provided permissions, return the permissions from either passedPermissions
       * or userPermissions as this is expected to be the full permission entity.
       */
      const actualUserPermissions = passedPermissions ?? userPermissions;

      const matchingPermissions = actualUserPermissions.filter(
        (permission) =>
          permissions.findIndex(
            (perm) =>
              perm.action === permission.action &&
              // Only check the subject if it's provided
              (perm.subject == undefined || perm.subject === permission.subject)
          ) >= 0
      );

      const middlewaredPermissions = await runRbacMiddleware(
        {
          user,
          permissions: userPermissions,
          pathname: locationRef.current.pathname,
          search: (rawQueryContext || rawQuery).split('?')[1] ?? '',
        },
        matchingPermissions
      );

      const shouldCheckConditions = middlewaredPermissions.some(
        (perm) => Array.isArray(perm.conditions) && perm.conditions.length > 0
      );

      if (!shouldCheckConditions) {
        return middlewaredPermissions;
      }

      const { data, error } = await checkPermissions({
        permissions: middlewaredPermissions.map((perm) => ({
          action: perm.action,
          subject: perm.subject,
        })),
      });

      if (error) {
        throw error;
      } else {
        return middlewaredPermissions.filter((_, index) => data?.data[index] === true);
      }
    },
    [checkPermissions, rawQuery, runRbacMiddleware, user, userPermissions]
  );

  const isLoading =
    isLoadingUser || isLoadingPermissions || (Boolean(token) && !user && !isUserError);

  React.useEffect(() => {
    const previousAdminId = discardedEditsAdminIdRef.current;
    if (previousAdminId === undefined || isLoading || adminUserId === undefined) {
      return;
    }

    discardedEditsAdminIdRef.current = undefined;
    if (previousAdminId !== adminUserId) {
      toggleNotification({
        type: 'info',
        message: formatMessage(REPLACED_SESSION_UNSAVED),
      });
    }
  }, [adminUserId, formatMessage, isLoading, toggleNotification]);

  return (
    <>
      <Provider
        token={token}
        user={user}
        login={login}
        logout={logout}
        permissions={userPermissions}
        checkUserHasPermissions={checkUserHasPermissions ?? NOOP_CHECK_USER_HAS_PERMISSIONS}
        refetchPermissions={refetchPermissions}
        isLoading={isLoading}
        isFetchingPermissions={isFetchingPermissions}
      >
        <MfaLoginProvider
          loginOrMfaChallenge={loginOrMfaChallenge}
          loginMfa={loginMfa}
          loginMfaWebauthn={loginMfaWebauthn}
        >
          {children}
        </MfaLoginProvider>
      </Provider>
      <Dialog.Root
        open={isSessionLogoutDialogOpen}
        onOpenChange={handleSessionLogoutDialogOpenChange}
      >
        <ConfirmDialog
          onConfirm={handleConfirmSessionLogout}
          onCancel={handleCancelSessionLogout}
          title={
            LOGOUT_PROMPTS[sessionLogoutReason].title
              ? formatMessage(LOGOUT_PROMPTS[sessionLogoutReason].title)
              : undefined
          }
          // Forced session-dead: no Cancel that pretends the session is still valid.
          startAction={isForcedLogout(sessionLogoutReason) ? <></> : undefined}
        >
          {formatMessage(LOGOUT_PROMPTS[sessionLogoutReason].body)}
        </ConfirmDialog>
      </Dialog.Root>
    </>
  );
};

export { AuthProvider, getAdminUserId, useAuth, useMfaLogin, STORAGE_KEYS };
export type { AuthContextValue, MfaLoginContextValue, Permission, User };
