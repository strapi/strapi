import { server } from '@tests/server';
import { render, screen, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';

import { useStrapiApp } from '../../../features/StrapiApp';
import { useInitQuery } from '../../../services/admin';
import { AuthPage } from '../AuthPage';

jest.mock('../../../features/StrapiApp', () => {
  const actual = jest.requireActual('../../../features/StrapiApp');

  return { ...actual, useStrapiApp: jest.fn(actual.useStrapiApp) };
});

const LocationDisplay = () => {
  const { pathname, search } = useLocation();

  return <div data-testid="location">{`${pathname}${search}`}</div>;
};

const renderAuthPage = (initialEntry: string) =>
  render(
    <Routes>
      <Route path="/auth/:authType" element={<AuthPage />} />
      <Route path="*" element={<LocationDisplay />} />
    </Routes>,
    { initialEntries: [initialEntry] }
  );

describe('AuthPage', () => {
  beforeEach(() => {
    // An admin already exists, otherwise every auth route funnels to `register-admin`
    server.use(http.get('/admin/init', () => HttpResponse.json({ data: { hasAdmin: true } })));
  });

  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  describe('when the user is already authenticated', () => {
    beforeEach(() => {
      window.localStorage.setItem('jwtToken', JSON.stringify('access-token'));
    });

    // The token lands in the store before the login form gets to navigate, so this
    // redirect is what decides where the user ends up.
    // https://github.com/strapi/strapi/issues/19557
    it('redirects to the `redirectTo` param instead of the home page', async () => {
      renderAuthPage('/auth/login?redirectTo=%2Fsettings');

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/settings');
      });
    });

    it('preserves the search params of the redirect target', async () => {
      renderAuthPage('/auth/login?redirectTo=%2Fprotected%3Fhello%3Dworld');

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/protected?hello=world');
      });
    });

    it('redirects to the home page when there is no `redirectTo` param', async () => {
      renderAuthPage('/auth/login');

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/');
      });
    });
  });

  it('redirects to the home page for an unknown auth type', async () => {
    renderAuthPage('/auth/not-an-auth-type');

    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/');
    });
  });

  describe('passkey login', () => {
    const { useStrapiApp: actualUseStrapiApp } = jest.requireActual('../../../features/StrapiApp');

    // The app loads the init data before it renders its routes
    const AuthPageAfterInit = () => (useInitQuery().data ? <AuthPage /> : null);

    const renderLogin = (search = '') =>
      render(
        <Routes>
          <Route path="/auth/:authType" element={<AuthPageAfterInit />} />
          <Route path="*" element={<LocationDisplay />} />
        </Routes>,
        { initialEntries: [`/auth/login${search}`] }
      );

    afterEach(() => {
      jest.mocked(useStrapiApp).mockImplementation(actualUseStrapiApp);
    });

    it('shows only the password form when no plugin registers a passkey login', async () => {
      renderLogin();

      expect(await screen.findByRole('button', { name: 'Login' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Use a passkey' })).not.toBeInTheDocument();
    });

    it('logs in with the token of the registered passkey login', async () => {
      const PasskeyButton = ({ onAuthenticated }: { onAuthenticated: (token: string) => void }) => (
        <button type="button" onClick={() => onAuthenticated('passkey-token')}>
          Use a passkey
        </button>
      );
      jest
        .mocked(useStrapiApp)
        .mockImplementation((consumer, selector) =>
          consumer === 'PasskeyLogin' ? PasskeyButton : actualUseStrapiApp(consumer, selector)
        );

      const { user } = renderLogin('?redirectTo=%2Fsettings');
      await user.click(await screen.findByRole('button', { name: 'Use a passkey' }));

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/settings');
      });
    });
  });
});
