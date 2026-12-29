import type * as React from 'react';

import { Navigate, useLocation, useMatch } from 'react-router-dom';

import { useTypedDispatch } from '../../core/store/hooks';
import { useAuth } from '../../features/Auth';
import { useStrapiApp } from '../../features/StrapiApp';
import { login } from '../../reducer';
import { useInitQuery } from '../../services/admin';
import { resetSessionExpiredNotification } from '../../utils/getFetchClient';

import { Login } from './components/Login';
import { AUTH_TYPES, FORMS, isAuthType } from './constants';
import { getRedirectTo } from './utils';

interface PasskeyLoginProps {
  onAuthenticated: (token: string) => void;
}

/* -------------------------------------------------------------------------------------------------
 * PasskeyLogin
 * -----------------------------------------------------------------------------------------------*/

// `strapi-plugin-admin-passkeys` patches this file in upstream Strapi, and leaves it alone when it
// finds the marker below. Keep the marker while that plugin runs its patch script.
// strapi-passkeys-login v1

/**
 * Renders the `passkeys.login` component a plugin registers. The access token it returns starts the
 * session, and `AuthPage` then redirects.
 */
const PasskeyLogin = () => {
  const dispatch = useTypedDispatch();
  const Component = useStrapiApp('PasskeyLogin', (state) => state.components['passkeys.login']) as
    React.ComponentType<PasskeyLoginProps> | undefined;

  if (!Component) {
    return null;
  }

  const handleAuthenticated = (token: string) => {
    resetSessionExpiredNotification();
    dispatch(login({ token, persist: false }));
  };

  return <Component onAuthenticated={handleAuthenticated} />;
};

/* -------------------------------------------------------------------------------------------------
 * AuthPage
 * -----------------------------------------------------------------------------------------------*/

const AuthPage = () => {
  const { search } = useLocation();
  const match = useMatch('/auth/:authType');
  const authType = match?.params.authType;
  const { data } = useInitQuery();
  const { hasAdmin } = data ?? {};

  const { token } = useAuth('AuthPage', (auth) => auth);

  if (!isAuthType(authType)) {
    return <Navigate to="/" />;
  }

  const Component = FORMS[authType];

  // Redirect the user to the login page if
  // the endpoint does not exists
  if (!Component) {
    return <Navigate to="/" />;
  }

  // User is already logged in
  if (authType !== AUTH_TYPES.REGISTER_ADMIN && authType !== AUTH_TYPES.REGISTER && token) {
    // Honour the `?redirectTo` the user was sent here with, otherwise logging in from a
    // deep link always lands on the home page. `login()` sets the token before the login
    // form gets to navigate, so this branch is what actually performs the redirect.
    // See https://github.com/strapi/strapi/issues/19557
    return <Navigate to={getRedirectTo(search)} />;
  }

  // there is already an admin user oo
  if (hasAdmin && authType === AUTH_TYPES.REGISTER_ADMIN && token) {
    return <Navigate to={getRedirectTo(search)} />;
  }

  // Redirect the user to the register-admin if it is the first user
  if (!hasAdmin && authType !== AUTH_TYPES.REGISTER_ADMIN) {
    return (
      <Navigate
        to={{
          pathname: `/auth/${AUTH_TYPES.REGISTER_ADMIN}`,
          // Forward the `?redirectTo` from /auth/login
          // /abc => /auth/login?redirectTo=%2Fabc => /auth/register-admin?redirectTo=%2Fabc
          search,
        }}
      />
    );
  }

  if (authType === AUTH_TYPES.LOGIN) {
    return (
      <Login>
        <PasskeyLogin />
      </Login>
    );
  }

  return <Component hasAdmin={hasAdmin} />;
};

export { AuthPage };
