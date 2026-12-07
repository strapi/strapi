/* eslint-disable check-file/filename-naming-convention */
import * as React from 'react';

import { render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { useQuery, useQueryClient } from 'react-query';

import { useTypedDispatch } from '../../core/store/hooks';
import { useAuth } from '../../features/Auth';
import {
  resetAdminApiState,
  useInformationQuery,
  useInitQuery,
  useProjectSettingsQuery,
} from '../../services/admin';
import { unstable_addRequestHeaders } from '../../utils/getFetchClient';
import { useClearAdminCache } from '../useClearAdminCache';
import { useMenu } from '../useMenu';

/** Counts the requests per path and keeps their headers, until `afterEach` stops it */
let stopRecording: () => void = () => {};
const recordRequests = () => {
  const requests: Array<{ path: string; headers: Headers }> = [];
  const listener = ({ request }: { request: Request }) => {
    requests.push({ path: new URL(request.url).pathname, headers: request.headers });
  };
  server.events.on('request:start', listener);
  stopRecording = () => server.events.removeListener('request:start', listener);

  return {
    count: (path: string) => requests.filter((request) => request.path === path).length,
    last: (path: string) => requests.findLast((request) => request.path === path),
  };
};

/** Each answer of the project settings names the space it was asked for */
let space = 'old';
let removeSpaceHeader: () => void;

beforeEach(() => {
  // A signed-in admin, so the current user and their permissions load
  window.localStorage.setItem('jwtToken', JSON.stringify('test-token'));
  space = 'old';
  removeSpaceHeader = unstable_addRequestHeaders(() => ({ 'x-space': space }));

  server.use(
    http.get('/admin/project-settings', ({ request }) =>
      HttpResponse.json({ menuLogo: { name: `logo of ${request.headers.get('x-space')}` } })
    ),
    // The kept queries answer per space too, to check that their new values land
    http.get('/admin/users/me', ({ request }) =>
      HttpResponse.json({
        data: { id: 1, firstname: `user of ${request.headers.get('x-space')}`, roles: [] },
      })
    ),
    http.get('/admin/users/me/permissions', ({ request }) =>
      HttpResponse.json({
        data: [{ id: 1, action: `read in ${request.headers.get('x-space')}`, subject: null }],
      })
    ),
    http.get('/admin/information', ({ request }) =>
      HttpResponse.json({
        data: { currentEnvironment: `environment of ${request.headers.get('x-space')}` },
      })
    )
  );
});

afterEach(() => {
  stopRecording();
  stopRecording = () => {};
  window.localStorage.removeItem('jwtToken');
  removeSpaceHeader();
});

/** What `AuthenticatedLayout` waits on before it shows a page, recorded on every render */
const layoutLoading: boolean[] = [];

const Page = ({
  showLateReader = false,
  calls = 1,
}: {
  showLateReader?: boolean;
  /** How many times the switch calls the function in a row, as two listeners would */
  calls?: number;
}) => {
  const clearAdminCache = useClearAdminCache();
  const queryClient = useQueryClient();
  const isLoadingAuth = useAuth('Page', (state) => state.isLoading);
  const user = useAuth('Page', (state) => state.user);
  const permissions = useAuth('Page', (state) => state.permissions);
  const init = useInitQuery();
  const information = useInformationQuery();
  const projectSettings = useProjectSettingsQuery();
  const reactQuery = useQuery(['demo'], () => `react-query of ${space}`);
  const menu = useMenu('none');

  const isLayoutLoading =
    isLoadingAuth || init.isLoading || information.isLoading || menu.isLoading;
  layoutLoading.push(isLayoutLoading);

  if (isLayoutLoading || !user) {
    return <p>Layout loading</p>;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          space = 'new';
          for (let call = 0; call < calls; call++) {
            clearAdminCache();
          }
        }}
      >
        Switch space
      </button>
      <p>{projectSettings.data?.menuLogo?.name ?? 'No settings'}</p>
      <p>{`User: ${user.firstname}`}</p>
      <p>{`Permissions: ${permissions.map(({ action }) => action).join()}`}</p>
      <p>{`Environment: ${information.data?.currentEnvironment}`}</p>
      <p>{reactQuery.data ?? 'No react-query data'}</p>
      <p>{`Inactive: ${String(queryClient.getQueryData(['inactive']) ?? 'none')}`}</p>
      {showLateReader ? <LateReader /> : null}
    </>
  );
};

/** A component that mounts while the kept queries refetch */
const LateReader = () => {
  const information = useInformationQuery();

  return <p>{information.isLoading ? 'Late reader loading' : 'Late reader has information'}</p>;
};

const renderPage = async (props?: React.ComponentProps<typeof Page>) => {
  layoutLoading.length = 0;
  const result = render(<Page {...props} />);
  expect(await screen.findByText('logo of old')).toBeInTheDocument();
  expect(await screen.findByText('react-query of old')).toBeInTheDocument();

  return result;
};

describe('useClearAdminCache', () => {
  it('refetches the data of the old context without the loading screen', async () => {
    const { user } = await renderPage();
    const loadedAt = layoutLoading.length;

    await user.click(screen.getByRole('button', { name: 'Switch space' }));

    expect(await screen.findByText('logo of new')).toBeInTheDocument();
    expect(await screen.findByText('react-query of new')).toBeInTheDocument();
    // Also through the refetch of the kept queries
    expect(await screen.findByText('Permissions: read in new')).toBeInTheDocument();
    expect(layoutLoading.slice(loadedAt)).not.toContain(true);
    expect(screen.queryByText('Layout loading')).not.toBeInTheDocument();
  });

  it('replaces the kept values with those of the new context', async () => {
    const { user } = await renderPage();
    expect(screen.getByText('User: user of old')).toBeInTheDocument();
    expect(screen.getByText('Permissions: read in old')).toBeInTheDocument();
    expect(screen.getByText('Environment: environment of old')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Switch space' }));

    expect(await screen.findByText('User: user of new')).toBeInTheDocument();
    expect(await screen.findByText('Permissions: read in new')).toBeInTheDocument();
    expect(await screen.findByText('Environment: environment of new')).toBeInTheDocument();
  });

  it('refetches init, information, the user and their permissions with the current headers', async () => {
    const requests = recordRequests();
    const { user } = await renderPage();
    const before = ['/admin/init', '/admin/information', '/admin/users/me'].map(requests.count);
    const permissionsBefore = requests.count('/admin/users/me/permissions');

    await user.click(screen.getByRole('button', { name: 'Switch space' }));

    await waitFor(() =>
      expect(requests.count('/admin/users/me/permissions')).toBe(permissionsBefore + 1)
    );
    expect(requests.last('/admin/users/me/permissions')?.headers.get('x-space')).toBe('new');
    expect(['/admin/init', '/admin/information', '/admin/users/me'].map(requests.count)).toEqual(
      before.map((count) => count + 1)
    );
  });

  it('keeps the values and refetches once when it is called twice in a row', async () => {
    const requests = recordRequests();
    const { user } = await renderPage({ calls: 2 });
    const loadedAt = layoutLoading.length;
    const paths = ['/admin/init', '/admin/information', '/admin/users/me'];
    const before = paths.map(requests.count);
    const permissionsBefore = requests.count('/admin/users/me/permissions');

    await user.click(screen.getByRole('button', { name: 'Switch space' }));

    expect(await screen.findByText('Permissions: read in new')).toBeInTheDocument();
    expect(await screen.findByText('User: user of new')).toBeInTheDocument();
    expect(layoutLoading.slice(loadedAt)).not.toContain(true);
    // The first call's refetches are skipped while the second call's restore is pending
    expect(paths.map(requests.count)).toEqual(before.map((count) => count + 1));
    expect(requests.count('/admin/users/me/permissions')).toBe(permissionsBefore + 1);
  });

  it('does not restore the previous user after a user change between two calls', async () => {
    const UserChange = () => {
      const clearAdminCache = useClearAdminCache();
      const dispatch = useTypedDispatch();
      const user = useAuth('UserChange', (state) => state.user);
      const isLoadingAuth = useAuth('UserChange', (state) => state.isLoading);
      layoutLoading.push(isLoadingAuth);

      if (!user) {
        return <p>No user</p>;
      }

      return (
        <button
          type="button"
          onClick={() => {
            clearAdminCache();
            // Logout or login of another admin, before the first restore has landed
            resetAdminApiState(dispatch);
            clearAdminCache();
          }}
        >
          Change user
        </button>
      );
    };
    layoutLoading.length = 0;
    const { user } = render(<UserChange />);
    const button = await screen.findByRole('button', { name: 'Change user' });
    const loadedAt = layoutLoading.length;

    await user.click(button);

    // The user is loaded again, as after any user change
    await waitFor(() => expect(layoutLoading.slice(loadedAt)).toContain(true));
  });

  it('gives the kept values to a component that mounts while they refetch', async () => {
    server.use(
      http.get('/admin/information', async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));

        return HttpResponse.json({ data: { currentEnvironment: 'development' } });
      })
    );
    const LateReaderToggle = () => {
      const [show, setShow] = React.useState(false);
      const clearAdminCache = useClearAdminCache();
      const information = useInformationQuery();

      if (!information.data) {
        return <p>Information loading</p>;
      }

      return (
        <>
          <button
            type="button"
            onClick={() => {
              clearAdminCache();
              setShow(true);
            }}
          >
            Switch and show
          </button>
          {show ? <LateReader /> : null}
        </>
      );
    };
    const { user } = render(<LateReaderToggle />);
    await user.click(await screen.findByRole('button', { name: 'Switch and show' }));

    // Right after the call, while the information request is still pending
    expect(screen.getByText('Late reader has information')).toBeInTheDocument();
    expect(screen.queryByText('Information loading')).not.toBeInTheDocument();
  });

  it('ignores an answer for the old context that comes after the call', async () => {
    let answerOldRequest: () => void = () => {};
    server.use(
      http.get('/admin/project-settings', async ({ request }) => {
        const requestSpace = request.headers.get('x-space');

        if (requestSpace === 'old') {
          await new Promise<void>((resolve) => {
            answerOldRequest = resolve;
          });
        }

        return HttpResponse.json({ menuLogo: { name: `logo of ${requestSpace}` } });
      })
    );

    const { user } = render(<Page />);
    const button = await screen.findByRole('button', { name: 'Switch space' });
    expect(screen.getByText('No settings')).toBeInTheDocument();

    await user.click(button);
    expect(await screen.findByText('logo of new')).toBeInTheDocument();

    answerOldRequest();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('logo of new')).toBeInTheDocument();
    expect(screen.queryByText('logo of old')).not.toBeInTheDocument();
  });

  it('clears the react-query cache, inactive queries included', async () => {
    const SeedInactive = () => {
      const queryClient = useQueryClient();
      React.useState(() => queryClient.setQueryData(['inactive'], 'old value'));

      return <Page />;
    };
    const { user } = render(<SeedInactive />);
    expect(await screen.findByText('Inactive: old value')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Switch space' }));

    expect(await screen.findByText('Inactive: none')).toBeInTheDocument();
  });
});
