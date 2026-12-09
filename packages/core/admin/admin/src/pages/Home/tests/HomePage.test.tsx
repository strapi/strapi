import * as React from 'react';

import { PuzzlePiece } from '@strapi/icons';
import { render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { SUPER_ADMIN_CODE } from '../../../../../shared/utils/super-admin';
import { initialState } from '../../../../tests/store';
import { HomePageCE } from '../HomePage';

import type { WidgetWithUID } from '../../../core/apis/Widgets';
import type { StrapiAppContextValue } from '../../../features/StrapiApp';

const createWidget = (
  id: string,
  title: string,
  restrictions: Pick<WidgetWithUID, 'roles' | 'permissions'> = {}
): WidgetWithUID => ({
  uid: `plugin::test.${id}`,
  icon: PuzzlePiece,
  title: { id: `test.${id}.title`, defaultMessage: title },
  component: async () => () => <p>{`${title} content`}</p>,
  ...restrictions,
});

const WIDGETS: WidgetWithUID[] = [
  createWidget('public', 'Public widget'),
  createWidget('super-admin-only', 'Super admin widget', { roles: [SUPER_ADMIN_CODE] }),
  createWidget('super-admin-and-permission', 'Super admin and permission widget', {
    roles: [SUPER_ADMIN_CODE],
    permissions: [{ action: 'admin::webhooks.read' }],
  }),
];

const mockGetAllWidgets = () => WIDGETS;

jest.mock('../../../features/StrapiApp', () => {
  const actual: typeof import('../../../features/StrapiApp') = jest.requireActual(
    '../../../features/StrapiApp'
  );

  return {
    ...actual,
    useStrapiApp: <Selected,>(
      name: string,
      selector: (state: StrapiAppContextValue) => Selected
    ): Selected =>
      actual.useStrapiApp(name, (state) =>
        selector({
          ...state,
          widgets: {
            ...state.widgets,
            getAll: mockGetAllWidgets,
          } as StrapiAppContextValue['widgets'],
        })
      ),
  };
});

const WEBHOOKS_READ_PERMISSION = {
  id: 1000,
  action: 'admin::webhooks.read',
  subject: null,
  properties: {},
  conditions: [],
  actionParameters: {},
};

const mockCurrentUser = ({
  roles,
  permissions,
}: {
  roles: Array<{ id: number; code: string; name: string }>;
  permissions: Array<typeof WEBHOOKS_READ_PERMISSION>;
}) => {
  server.use(
    http.get('/admin/users/me', () =>
      HttpResponse.json({
        data: {
          id: 1,
          email: 'ted.lasso@afcrichmond.co.uk',
          firstname: 'Ted',
          lastname: 'Lasso',
          preferedLanguage: 'en',
          roles,
        },
      })
    ),
    http.get('/admin/users/me/permissions', () => HttpResponse.json({ data: permissions })),
    http.get('/admin/homepage/layout', () => HttpResponse.json({ data: {} })),
    http.get('/admin/homepage/key-statistics', () => HttpResponse.json({ data: {} })),
    http.get('/content-manager/homepage/count-documents', () => HttpResponse.json({ data: {} }))
  );
};

const SUPER_ADMIN_ROLE = { id: 1, code: SUPER_ADMIN_CODE, name: 'Super Admin' };
const EDITOR_ROLE = { id: 2, code: 'strapi-editor', name: 'Editor' };

/**
 * With a token in the store, the AuthProvider fetches the current user and their permissions
 * from the mocked `/admin/users/me` endpoints.
 */
const renderHomePage = () =>
  render(<HomePageCE />, {
    providerOptions: {
      storeConfig: {
        preloadedState: { admin_app: { ...initialState().admin_app, token: 'test-token' } },
      },
    },
  });

describe('HomePage widgets', () => {
  it('hides the widgets restricted to a role the user does not have', async () => {
    mockCurrentUser({ roles: [EDITOR_ROLE], permissions: [WEBHOOKS_READ_PERMISSION] });

    renderHomePage();

    await screen.findByText('Hello Ted');
    expect(await screen.findByText('Public widget content')).toBeInTheDocument();

    expect(screen.queryByText('Super admin widget')).not.toBeInTheDocument();
    // The editor has the permission, but not the role.
    expect(screen.queryByText('Super admin and permission widget')).not.toBeInTheDocument();
  });

  it('shows the widgets restricted to a role the user has', async () => {
    mockCurrentUser({
      roles: [EDITOR_ROLE, SUPER_ADMIN_ROLE],
      permissions: [WEBHOOKS_READ_PERMISSION],
    });

    renderHomePage();

    await screen.findByText('Hello Ted');
    expect(await screen.findByText('Public widget content')).toBeInTheDocument();
    expect(await screen.findByText('Super admin widget content')).toBeInTheDocument();
    expect(
      await screen.findByText('Super admin and permission widget content')
    ).toBeInTheDocument();
  });

  it('hides a widget when the user has its role but not its permissions', async () => {
    mockCurrentUser({ roles: [SUPER_ADMIN_ROLE], permissions: [] });

    renderHomePage();

    await screen.findByText('Hello Ted');
    expect(await screen.findByText('Super admin widget content')).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.queryByText('Super admin and permission widget')).not.toBeInTheDocument()
    );
  });
});
