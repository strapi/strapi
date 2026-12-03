import * as React from 'react';

import { Flex, Typography, IconButton, Dialog } from '@strapi/design-system';
import { Pencil, Trash } from '@strapi/icons';
import * as qs from 'qs';
import { MessageDescriptor, useIntl } from 'react-intl';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';

import { SanitizedAdminUser } from '../../../../../../shared/contracts/shared';
import { ConfirmDialog } from '../../../../components/ConfirmDialog';
import { Filters, toApiFilters } from '../../../../components/Filters';
import { Layouts } from '../../../../components/Layouts/Layout';
import { Page } from '../../../../components/PageHelpers';
import { Pagination } from '../../../../components/Pagination';
import { SearchInput } from '../../../../components/SearchInput';
import { SettingsListToolbarFilters } from '../../../../components/SettingsListToolbarFilters';
import { Table } from '../../../../components/Table';
import { useTypedSelector } from '../../../../core/store/hooks';
import { useAuth } from '../../../../features/Auth';
import { useNotification } from '../../../../features/Notifications';
import { useAPIErrorHandler } from '../../../../hooks/useAPIErrorHandler';
import { useEnterprise } from '../../../../hooks/useEnterprise';
import { useRBAC } from '../../../../hooks/useRBAC';
import {
  useSettingsListFilters,
  useSettingsListHeaders,
  useSettingsListPluginParams,
} from '../../../../hooks/useSettingsListExtensions';
import { useAdminUsers, useDeleteManyUsersMutation } from '../../../../services/users';
import { getDisplayName } from '../../../../utils/users';

import { CreateActionCE } from './components/CreateActionCE';
import { ModalForm } from './components/NewUserForm';
import { TwoFactorStatus } from './components/TwoFactorStatus';
import { UserStatus } from './components/UserStatus';

import type { AdminUserMfaState, FindAll } from '../../../../../../shared/contracts/user';

/* -------------------------------------------------------------------------------------------------
 * ListPageCE
 * -----------------------------------------------------------------------------------------------*/

const ListPageCE = () => {
  const { _unstableFormatAPIError: formatAPIError } = useAPIErrorHandler();
  const [isModalOpened, setIsModalOpen] = React.useState(false);
  const permissions = useTypedSelector((state) => state.admin_app.permissions);
  const {
    allowedActions: { canCreate, canDelete, canRead },
  } = useRBAC(permissions.settings?.users);
  const navigate = useNavigate();
  const { toggleNotification } = useNotification();
  const { formatMessage } = useIntl();
  const { search } = useLocation();
  const [showDeleteConfirmation, setShowDeleteConfirmation] = React.useState(false);
  const [idsToDelete, setIdsToDelete] = React.useState<Array<SanitizedAdminUser['id']>>([]);
  const { filters: filterOptions, toolbarFilters } = useSettingsListFilters('users', FILTERS);
  const pluginParams = useSettingsListPluginParams(toolbarFilters);
  const { plugins: _plugins, ...urlParams } = qs.parse(search, { ignoreQueryPrefix: true });
  const { data, isError, isLoading } = useAdminUsers({
    ...urlParams,
    filters: toApiFilters(
      urlParams.filters as { $and?: unknown } | undefined,
      filterOptions
    ) as FindAll.Request['query']['filters'],
    ...pluginParams,
  });
  const { user: currentUser } = useAuth('ListPageCE', (auth) => auth);
  const { pagination, users = [] } = data ?? {};

  const CreateAction = useEnterprise(
    CreateActionCE,
    async () =>
      (
        await import('../../../../../../ee/admin/src/pages/SettingsPage/pages/Users/components/CreateActionEE')
      ).CreateActionEE
  );

  const LicenseLimitBanner = useEnterprise(
    null,
    async () =>
      (
        await import('../../../../../../ee/admin/src/pages/SettingsPage/pages/Users/components/LicenseLimitBanner')
      ).LicenseLimitBanner
  );

  // Only when the rows carry two-factor state
  const showTwoFactor = users.some((user) => 'mfaEnabledAt' in user);
  // With the feature on, the status column is a plain "Status" next to the two-factor column; the
  // list without it keeps its "User status" header. Memoized: the extension hook recomputes on a
  // new array.
  const coreHeaders = React.useMemo(
    () =>
      showTwoFactor
        ? [
            ...TABLE_HEADERS.map((header) =>
              header.name === 'isActive' ? { ...header, label: STATUS_LABEL } : header
            ),
            TWO_FACTOR_HEADER,
          ]
        : TABLE_HEADERS,
    [showTwoFactor]
  );
  const headers = useSettingsListHeaders('users', coreHeaders);

  const title = formatMessage({
    id: 'global.users',
    defaultMessage: 'Users',
  });

  const handleToggle = () => {
    setIsModalOpen((prev) => !prev);
  };

  const [deleteAll] = useDeleteManyUsersMutation();
  const handleDeleteAll = async (ids: Array<SanitizedAdminUser['id']>) => {
    try {
      const res = await deleteAll({ ids });

      if ('error' in res) {
        toggleNotification({
          type: 'danger',
          message: formatAPIError(res.error),
        });
      }
    } catch {
      toggleNotification({
        type: 'danger',
        message: formatMessage({
          id: 'global.error',
          defaultMessage: 'An error occurred',
        }),
      });
    }
  };

  const handleRowClick = (id: SanitizedAdminUser['id']) => () => {
    if (canRead) {
      navigate(id.toString());
    }
  };

  const handleDeleteClick = (id: SanitizedAdminUser['id']) => async () => {
    setIdsToDelete([id]);
    setShowDeleteConfirmation(true);
  };

  const confirmDelete = async () => {
    await handleDeleteAll(idsToDelete);
    setShowDeleteConfirmation(false);
  };

  // block rendering until the EE component is fully loaded
  if (!CreateAction) {
    return null;
  }

  if (isError) {
    return <Page.Error />;
  }

  return (
    <Page.Main aria-busy={isLoading}>
      <Page.Title>
        {formatMessage(
          { id: 'Settings.PageTitle', defaultMessage: 'Settings - {name}' },
          {
            name: 'Users',
          }
        )}
      </Page.Title>
      <Layouts.Header
        primaryAction={canCreate && <CreateAction onClick={handleToggle} />}
        title={title}
        subtitle={formatMessage({
          id: 'Settings.permissions.users.listview.header.subtitle',
          defaultMessage: 'All the users who have access to the Strapi admin panel',
        })}
      />
      {LicenseLimitBanner && <LicenseLimitBanner />}
      <Layouts.Action
        startActions={
          <>
            <SearchInput
              label={formatMessage(
                { id: 'app.component.search.label', defaultMessage: 'Search for {target}' },
                { target: title }
              )}
            />
            <Filters.Root options={filterOptions}>
              <Filters.Trigger />
              <Filters.Popover zIndex={499} />
              <Filters.List />
            </Filters.Root>
          </>
        }
        endActions={
          toolbarFilters.length > 0 ? (
            <SettingsListToolbarFilters filters={toolbarFilters} />
          ) : undefined
        }
      />
      <Layouts.Content>
        <Table.Root rows={users} headers={headers}>
          <Table.ActionBar />
          <Table.Content>
            <Table.Head>
              {canDelete ? <Table.HeaderCheckboxCell /> : null}
              {headers.map((header) => (
                <Table.HeaderCell key={header.name} {...header} />
              ))}
            </Table.Head>
            <Table.Empty />
            <Table.Loading />
            <Table.Body>
              {users.map((user) => (
                <Table.Row
                  key={user.id}
                  onClick={handleRowClick(user.id)}
                  cursor={canRead ? 'pointer' : 'default'}
                >
                  {canDelete ? <Table.CheckboxCell id={user.id} /> : null}
                  {headers.map(({ cellFormatter, name, ...rest }) => {
                    return (
                      <Table.Cell key={name}>
                        {typeof cellFormatter === 'function' ? (
                          cellFormatter(user, { name, ...rest })
                        ) : (
                          // @ts-expect-error – name === "roles" has the data value of `AdminRole[]` but the header has a cellFormatter value so this shouldn't be called.
                          <Typography textColor="neutral800">{user[name] || '-'}</Typography>
                        )}
                      </Table.Cell>
                    );
                  })}
                  {canRead || canDelete ? (
                    <Table.Cell onClick={(e) => e.stopPropagation()}>
                      <Flex justifyContent="end">
                        {canRead ? (
                          <IconButton
                            tag={NavLink}
                            to={user.id.toString()}
                            label={formatMessage(
                              { id: 'app.component.table.edit', defaultMessage: 'Edit {target}' },
                              { target: getDisplayName(user) }
                            )}
                            variant="ghost"
                          >
                            <Pencil />
                          </IconButton>
                        ) : null}
                        {canDelete && currentUser?.id !== user.id ? (
                          <IconButton
                            onClick={handleDeleteClick(user.id)}
                            label={formatMessage(
                              { id: 'global.delete-target', defaultMessage: 'Delete {target}' },
                              { target: getDisplayName(user) }
                            )}
                            variant="ghost"
                          >
                            <Trash />
                          </IconButton>
                        ) : null}
                      </Flex>
                    </Table.Cell>
                  ) : null}
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Content>
        </Table.Root>
        <Pagination.Root {...pagination}>
          <Pagination.PageSize />
          <Pagination.Links />
        </Pagination.Root>
      </Layouts.Content>
      {isModalOpened && <ModalForm onToggle={handleToggle} />}
      <Dialog.Root open={showDeleteConfirmation} onOpenChange={setShowDeleteConfirmation}>
        <ConfirmDialog onConfirm={confirmDelete} />
      </Dialog.Root>
    </Page.Main>
  );
};

const TABLE_HEADERS: Array<
  Omit<Table.Header<SanitizedAdminUser, object>, 'label'> & { label: MessageDescriptor }
> = [
  {
    name: 'firstname',
    label: {
      id: 'Settings.permissions.users.firstname',
      defaultMessage: 'Firstname',
    },
    sortable: true,
  },
  {
    name: 'lastname',
    label: {
      id: 'Settings.permissions.users.lastname',
      defaultMessage: 'Lastname',
    },
    sortable: true,
  },
  {
    name: 'email',
    label: { id: 'Settings.permissions.users.email', defaultMessage: 'Email' },
    sortable: true,
  },
  {
    name: 'roles',
    label: {
      id: 'Settings.permissions.users.roles',
      defaultMessage: 'Roles',
    },
    sortable: false,
    cellFormatter({ roles }) {
      return (
        <Typography textColor="neutral800">{roles.map((role) => role.name).join(',\n')}</Typography>
      );
    },
  },
  {
    name: 'username',
    label: {
      id: 'Settings.permissions.users.username',
      defaultMessage: 'Username',
    },
    sortable: true,
  },
  {
    name: 'isActive',
    label: {
      id: 'Settings.permissions.users.user-status',
      defaultMessage: 'User status',
    },
    sortable: false,
    cellFormatter(user) {
      return <UserStatus user={user as SanitizedAdminUser & AdminUserMfaState} />;
    },
  },
];

/** The status column's header when the list also shows the two-factor column. */
const STATUS_LABEL = {
  id: 'Settings.permissions.users.status',
  defaultMessage: 'Status',
};

/** Two-factor enforcement state per row. */
const TWO_FACTOR_HEADER: (typeof TABLE_HEADERS)[number] = {
  // Not a column on the row type; the cell reads the appended state directly.
  name: 'mfaEnabledAt' as keyof SanitizedAdminUser,
  label: {
    id: 'Settings.permissions.users.mfa.column',
    defaultMessage: 'Two-factor',
  },
  sortable: false,
  cellFormatter(user) {
    return <TwoFactorStatus user={user as AdminUserMfaState} />;
  },
};

const FILTERS = [
  {
    name: 'firstname',
    label: 'Firstname',
    type: 'string',
  },
  {
    name: 'lastname',
    label: 'Lastname',
    type: 'string',
  },
  {
    name: 'email',
    label: 'Email',
    type: 'email',
  },
  {
    name: 'username',
    label: 'Username',
    type: 'string',
  },
  {
    name: 'isActive',
    label: 'Active user',
    type: 'boolean',
  },
] satisfies Filters.Filter[];

const ListPage = ListPageCE;

/* -------------------------------------------------------------------------------------------------
 * ProtectedListPage
 * -----------------------------------------------------------------------------------------------*/

const ProtectedListPage = () => {
  const permissions = useTypedSelector((state) => state.admin_app.permissions.settings?.users.read);

  return (
    <Page.Protect permissions={permissions}>
      <ListPage />
    </Page.Protect>
  );
};

export { ProtectedListPage, ListPage, ListPageCE };
