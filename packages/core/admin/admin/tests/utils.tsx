/* eslint-disable check-file/filename-naming-convention */

import * as React from 'react';

import { ConfigureStoreOptions, configureStore } from '@reduxjs/toolkit';
import { fixtures } from '@strapi/admin-test-utils';
import { darkTheme, lightTheme } from '@strapi/design-system';
import {
  fireEvent,
  renderHook as renderHookRTL,
  render as renderRTL,
  waitFor,
  RenderOptions as RTLRenderOptions,
  RenderResult,
  act,
  screen,
  RenderHookOptions,
  RenderHookResult,
  Queries,
} from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { QueryClient, QueryClientProvider, setLogger } from 'react-query';
import { Provider } from 'react-redux';
import { MemoryRouterProps, RouterProvider, createMemoryRouter } from 'react-router-dom';

import { GuidedTourContext } from '../src/components/GuidedTour/Context';
import { LanguageProvider } from '../src/components/LanguageProvider';
import { Theme } from '../src/components/Theme';
import { FormFields } from '../src/core/apis/FormFields';
import { MainNav } from '../src/core/apis/MainNav';
import { RBAC } from '../src/core/apis/rbac';
import { AppInfoProvider } from '../src/features/AppInfo';
import { AuthProvider, type Permission } from '../src/features/Auth';
import { _internalConfigurationContextProvider as ConfigurationContextProvider } from '../src/features/Configuration';
import { NotificationsProvider } from '../src/features/Notifications';
import { StrapiAppProvider } from '../src/features/StrapiApp';
import { reducer as appReducer } from '../src/reducer';
import { adminApi } from '../src/services/api';

import { server } from './server';
import { initialState } from './store';

const EMPTY_PERMISSIONS: NonNullable<ProvidersProps['permissions']> = [];

setLogger({
  log: () => {},
  warn: () => {},
  error: () => {},
});

/**
 * RTL's `rerender()` updates the `children` passed to our test `render()` helper.
 * However, we keep a stable `routerRef` to avoid recreating the data router (which
 * can crash React Router). That means the route element tree would otherwise keep
 * rendering the initial children forever.
 *
 * We solve this by passing `children` via React context, so consumers inside the
 * router element tree still update on rerenders without recreating the router.
 */
const TestChildrenContext = React.createContext<React.ReactNode>(null);

const TestChildrenOutlet = () => {
  return <>{React.useContext(TestChildrenContext)}</>;
};

interface ProvidersProps {
  children: React.ReactNode;
  initialEntries?: MemoryRouterProps['initialEntries'];
  storeConfig?: Partial<ConfigureStoreOptions>;
  permissions?: Permission[] | ((defaultPermissions: Permission[]) => Permission[] | undefined);
  /** Defaults to returning the initial value, as if no plugin registered a handler */
  runHookWaterfall?: (name: string, initialValue: unknown) => unknown;
  mainNav?: MainNav;
  formFields?: FormFields;
}

const defaultTestStoreConfig = () => ({
  preloadedState: initialState(),
  reducer: {
    [adminApi.reducerPath]: adminApi.reducer,
    admin_app: appReducer,
  },
  // @ts-expect-error – this fails.
  middleware: (getDefaultMiddleware) => [
    ...getDefaultMiddleware({
      // Disable timing checks for test env
      immutableCheck: false,
      serializableCheck: false,
    }),
    adminApi.middleware,
  ],
});

const DEFAULT_PERMISSIONS = [
  ...fixtures.permissions.allPermissions,
  {
    id: 314,
    action: 'admin::users.read',
    subject: null,
    properties: {},
    conditions: [],
    actionParameters: {},
  },
];

const passthroughHookWaterfall = (_name: string, initialValue: unknown) => initialValue;

const Providers = ({
  children,
  initialEntries,
  storeConfig,
  permissions = EMPTY_PERMISSIONS,
  runHookWaterfall = passthroughHookWaterfall,
  mainNav,
  formFields,
}: ProvidersProps) => {
  /**
   * Keep these instances stable for the lifetime of the render.
   * Recreating the data router on rerenders can crash React Router.
   */
  const queryClientRef = React.useRef<QueryClient | null>(null);
  const storeRef = React.useRef<ReturnType<typeof configureStore> | null>(null);
  const routerRef = React.useRef<ReturnType<typeof createMemoryRouter> | null>(null);
  const mainNavRef = React.useRef<MainNav | null>(null);

  if (mainNavRef.current === null) {
    mainNavRef.current = mainNav ?? new MainNav();
  }

  if (queryClientRef.current === null) {
    queryClientRef.current = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });
  }

  if (storeRef.current === null) {
    storeRef.current = configureStore({
      ...defaultTestStoreConfig(),
      ...storeConfig,
    });
  }

  let allPermissions: Permission[];

  if (typeof permissions === 'function') {
    /**
     * The callback form can return `undefined` to mean "use defaults".
     * Guard against passing `undefined` into AuthProvider.
     */
    allPermissions = permissions(DEFAULT_PERMISSIONS) ?? DEFAULT_PERMISSIONS;
  } else {
    allPermissions = [...DEFAULT_PERMISSIONS, ...permissions];
  }

  if (routerRef.current === null) {
    routerRef.current = createMemoryRouter(
      [
        {
          path: '/*',
          element: (
            <StrapiAppProvider
              components={{}}
              rbac={new RBAC()}
              widgets={
                {
                  widgets: [],
                  getAll: jest.fn(),
                  register: jest.fn(),
                } as unknown as React.ComponentProps<typeof StrapiAppProvider>['widgets']
              }
              unstable_mainNav={mainNavRef.current}
              formFields={formFields ?? new FormFields()}
              customFields={{
                customFields: {},
                get: jest.fn().mockReturnValue({
                  name: 'color',
                  pluginId: 'mycustomfields',
                  type: 'text',
                  icon: jest.fn(),
                  intlLabel: {
                    id: 'mycustomfields.color.label',
                    defaultMessage: 'Color',
                  },
                  intlDescription: {
                    id: 'mycustomfields.color.description',
                    defaultMessage: 'Select any color',
                  },
                  components: {
                    Input: jest.fn().mockResolvedValue({ default: jest.fn() }),
                  },
                }),
                getAll: jest.fn(),
                register: jest.fn(),
              }}
              fields={{}}
              menu={[]}
              getAdminInjectedComponents={jest.fn()}
              getPlugin={jest.fn()}
              plugins={{}}
              runHookParallel={jest.fn()}
              runHookWaterfall={
                runHookWaterfall as React.ComponentProps<
                  typeof StrapiAppProvider
                >['runHookWaterfall']
              }
              runHookSeries={jest.fn()}
              settings={{}}
            >
              <Provider store={storeRef.current!}>
                <LanguageProvider messages={{}}>
                  <Theme
                    themes={{
                      dark: darkTheme,
                      light: lightTheme,
                    }}
                  >
                    <NotificationsProvider>
                      <AuthProvider _defaultPermissions={allPermissions} _disableRenewToken={true}>
                        <QueryClientProvider client={queryClientRef.current!}>
                          <DndProvider backend={HTML5Backend}>
                            <GuidedTourContext enabled={false}>
                              <ConfigurationContextProvider
                                showReleaseNotification={false}
                                logos={{
                                  auth: { default: 'default' },
                                  menu: { default: 'default' },
                                }}
                                updateProjectSettings={jest.fn()}
                              >
                                <AppInfoProvider
                                  autoReload
                                  useYarn
                                  dependencies={{
                                    '@strapi/plugin-documentation': '4.2.0',
                                    '@strapi/provider-upload-cloudinary': '4.2.0',
                                  }}
                                  strapiVersion="4.1.0"
                                  communityEdition
                                  shouldUpdateStrapi={false}
                                >
                                  <TestChildrenOutlet />
                                </AppInfoProvider>
                              </ConfigurationContextProvider>
                            </GuidedTourContext>
                          </DndProvider>
                        </QueryClientProvider>
                      </AuthProvider>
                    </NotificationsProvider>
                  </Theme>
                </LanguageProvider>
              </Provider>
            </StrapiAppProvider>
          ),
        },
      ],
      {
        initialEntries,
      }
    );
  }

  // en is the default locale of the admin app.
  return (
    <TestChildrenContext.Provider value={children}>
      <RouterProvider router={routerRef.current!} />
    </TestChildrenContext.Provider>
  );
};

const fallbackWrapper = ({ children }: { children: React.ReactNode }) => <>{children}</>;

export interface RenderOptions {
  renderOptions?: RTLRenderOptions;
  userEventOptions?: Parameters<typeof userEvent.setup>[0];
  initialEntries?: MemoryRouterProps['initialEntries'];
  providerOptions?: Pick<
    ProvidersProps,
    'storeConfig' | 'permissions' | 'runHookWaterfall' | 'mainNav' | 'formFields'
  >;
}

/**
 * @alpha
 * @description A custom render function that wraps the component with the necessary providers,
 * for use of testing components within the Strapi Admin.
 */
const render = (
  ui: React.ReactElement,
  { renderOptions, userEventOptions, initialEntries, providerOptions }: RenderOptions = {}
): RenderResult & { user: ReturnType<typeof userEvent.setup> } => {
  const { wrapper: Wrapper = fallbackWrapper, ...restOptions } = renderOptions ?? {};

  return {
    ...renderRTL(ui, {
      wrapper: ({ children }) => (
        <Providers initialEntries={initialEntries} {...providerOptions}>
          <Wrapper>{children}</Wrapper>
        </Providers>
      ),
      ...restOptions,
    }),
    user: userEvent.setup({
      skipHover: true,
      ...userEventOptions,
    }),
  };
};

/**
 * @alpha
 * @description A custom render-hook function that wraps the component with the necessary providers,
 * for use of testing hooks within the Strapi Admin.
 */
const renderHook = <
  Result,
  Props,
  Q extends Queries,
  Container extends Element | DocumentFragment = HTMLElement,
  BaseElement extends Element | DocumentFragment = Container,
>(
  hook: (initialProps: Props) => Result,
  options?: RenderHookOptions<Props, Q, Container, BaseElement> &
    Pick<RenderOptions, 'initialEntries' | 'providerOptions'>
): RenderHookResult<Result, Props> => {
  const {
    wrapper: Wrapper = fallbackWrapper,
    initialEntries,
    providerOptions,
    ...restOptions
  } = options ?? {};

  return renderHookRTL(hook, {
    wrapper: ({ children }) => (
      <Providers initialEntries={initialEntries} {...providerOptions}>
        <Wrapper>{children}</Wrapper>
      </Providers>
    ),
    ...restOptions,
  });
};

export { render, renderHook, waitFor, server, act, screen, fireEvent, defaultTestStoreConfig };
