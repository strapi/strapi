import * as React from 'react';

import { Alert, Box, Button, Flex, Link, Main } from '@strapi/design-system';
import { Check } from '@strapi/icons';
import { Formik, FormikHelpers } from 'formik';
import { useIntl } from 'react-intl';
import { Navigate, NavLink, useMatch } from 'react-router-dom';
import { styled } from 'styled-components';
import * as yup from 'yup';

import { SUPER_ADMIN_CODE } from '../../../../../../shared/utils/super-admin';
import { Layouts } from '../../../../components/Layouts/Layout';
import { Page } from '../../../../components/PageHelpers';
import { useTypedSelector } from '../../../../core/store/hooks';
import { useAuth } from '../../../../features/Auth';
import { BackButton } from '../../../../features/BackButton';
import { useNotification } from '../../../../features/Notifications';
import { useTracking } from '../../../../features/Tracking';
import { useAdminRoles } from '../../../../hooks/useAdminRoles';
import { useAPIErrorHandler } from '../../../../hooks/useAPIErrorHandler';
import { useRoleTwoFactorRequirement } from '../../../../hooks/useRoleTwoFactorRequirement';
import {
  useGetRolePermissionLayoutQuery,
  useGetRolePermissionsQuery,
  useUpdateRoleMutation,
  useUpdateRolePermissionsMutation,
} from '../../../../services/users';
import { isBaseQueryError } from '../../../../utils/baseQuery';
import { translatedErrors } from '../../../../utils/translatedErrors';

import { Permissions, PermissionsAPI } from './components/Permissions';
import { RoleForm } from './components/RoleForm';
import { isPermissionsCeilingError } from './utils/isPermissionsCeilingError';

const RequirementAlert = styled(Alert)`
  > button {
    display: none;
  }
`;

const EDIT_ROLE_SCHEMA = yup.object().shape({
  name: yup.string().required(translatedErrors.required.id),
  description: yup.string().optional(),
});

/**
 * TODO: be nice if we could just infer this from the schema
 */
interface EditRoleFormValues {
  name: string;
  description: string;
}

const EditPage = () => {
  const { toggleNotification } = useNotification();
  const { formatMessage } = useIntl();
  const match = useMatch('/settings/roles/:id');
  const id = match?.params.id;
  const permissionsRef = React.useRef<PermissionsAPI>(null);
  const [hasLocaleValidationErrors, setHasLocaleValidationErrors] = React.useState(false);
  const { trackUsage } = useTracking();
  const isTwoFactorRequiredFor = useRoleTwoFactorRequirement();
  const {
    _unstableFormatAPIError: formatAPIError,
    _unstableFormatValidationErrors: formatValidationErrors,
  } = useAPIErrorHandler();

  /**
   * An admin cannot grant a permission they do not hold themselves, so the permissions
   * tree is restricted to the current user's own permissions unless they are a super admin.
   */
  const currentUserPermissions = useAuth('EditPage', (state) => state.permissions);
  const currentUser = useAuth('EditPage', (state) => state.user);
  const isCurrentUserSuperAdmin =
    currentUser?.roles.some((role) => role.code === SUPER_ADMIN_CODE) ?? false;

  const { isLoading: isLoadingPermissionsLayout, data: permissionsLayout } =
    useGetRolePermissionLayoutQuery({
      /**
       * Role here is a query param so if there's no role we pass an empty string
       * which returns us a default layout.
       */
      role: id ?? '',
    });

  const {
    roles,
    isLoading: isRoleLoading,
    refetch: refetchRole,
  } = useAdminRoles(
    { id },
    {
      refetchOnMountOrArgChange: true,
    }
  );

  const role = roles[0] ?? {};

  const { data: permissions, isLoading: isLoadingPermissions } = useGetRolePermissionsQuery(
    {
      id: id!,
    },
    {
      skip: !id,
      refetchOnMountOrArgChange: true,
    }
  );

  const [updateRole] = useUpdateRoleMutation();
  const [updateRolePermissions] = useUpdateRolePermissionsMutation();

  if (!id) {
    return <Navigate to="/settings/roles" />;
  }

  const handleEditRoleSubmit = async (
    data: EditRoleFormValues,
    formik: FormikHelpers<EditRoleFormValues>
  ) => {
    // Re-check via ref on submit: state may lag behind the latest matrix edits when save is clicked quickly
    if (permissionsRef.current?.hasLocaleValidationErrors()) {
      return;
    }

    try {
      const { permissionsToSend, didUpdateConditions } =
        permissionsRef.current?.getPermissions() ?? {};

      // Save the permissions first: when the server rejects them (for instance a permission the
      // user does not hold), the name and description are not saved either
      if (role.code !== SUPER_ADMIN_CODE && permissionsToSend) {
        const updateRes = await updateRolePermissions({
          id,
          permissions: permissionsToSend,
        });

        if ('error' in updateRes) {
          if (isBaseQueryError(updateRes.error) && updateRes.error.name === 'ValidationError') {
            formik.setErrors(formatValidationErrors(updateRes.error));
          } else {
            toggleNotification({
              type: 'danger',
              message: isPermissionsCeilingError(updateRes.error)
                ? formatMessage({
                    id: 'Settings.permissions.cannot-grant-unheld.error',
                    defaultMessage:
                      "Some permissions could not be saved because you don't have them yourself.",
                  })
                : formatAPIError(updateRes.error),
            });
          }

          return;
        }

        if (didUpdateConditions) {
          trackUsage('didUpdateConditions');
        }
      }

      const res = await updateRole({
        id,
        ...data,
      });

      if ('error' in res) {
        if (isBaseQueryError(res.error) && res.error.name === 'ValidationError') {
          formik.setErrors(formatValidationErrors(res.error));
        } else {
          toggleNotification({
            type: 'danger',
            message: formatAPIError(res.error),
          });
        }

        return;
      }

      permissionsRef.current?.setFormAfterSubmit();
      // Plugin fields remount and load their saved values again
      formik.setFieldValue('plugins', undefined);

      await refetchRole();

      toggleNotification({
        type: 'success',
        message: formatMessage({ id: 'notification.success.saved' }),
      });
    } catch {
      toggleNotification({
        type: 'danger',
        message: formatMessage({ id: 'notification.error', defaultMessage: 'An error occurred' }),
      });
    }
  };

  // A plugin made the role read-only: it opens like the Super Admin role, with the plugin's reason
  const isReadOnly = !isRoleLoading && role.readOnly === true;
  const isFormDisabled = (!isRoleLoading && role.code === SUPER_ADMIN_CODE) || isReadOnly;

  // Without the role, the form and its plugin fields would act as if they created one
  if (!isRoleLoading && !roles[0]) {
    return <Page.Error />;
  }

  if (isLoadingPermissionsLayout || isRoleLoading || isLoadingPermissions || !permissionsLayout) {
    return <Page.Loading />;
  }

  return (
    <Main>
      <Page.Title>
        {formatMessage(
          { id: 'Settings.PageTitle', defaultMessage: 'Settings - {name}' },
          {
            name: 'Roles',
          }
        )}
      </Page.Title>
      <Formik
        enableReinitialize
        initialValues={
          {
            name: role.name ?? '',
            description: role.description ?? '',
          } satisfies EditRoleFormValues
        }
        onSubmit={handleEditRoleSubmit}
        validationSchema={EDIT_ROLE_SCHEMA}
        validateOnChange={false}
      >
        {({ handleSubmit, values, errors, handleChange, handleBlur, isSubmitting }) => (
          <form onSubmit={handleSubmit}>
            <Layouts.Header
              primaryAction={
                <Button
                  type="submit"
                  startIcon={<Check />}
                  disabled={isFormDisabled || hasLocaleValidationErrors}
                  loading={isSubmitting}
                  fullWidth
                >
                  {formatMessage({
                    id: 'global.save',
                    defaultMessage: 'Save',
                  })}
                </Button>
              }
              title={
                isReadOnly
                  ? formatMessage({
                      id: 'Settings.roles.view.title',
                      defaultMessage: 'View a role',
                    })
                  : formatMessage({
                      id: 'Settings.roles.edit.title',
                      defaultMessage: 'Edit a role',
                    })
              }
              subtitle={formatMessage({
                id: 'Settings.roles.create.description',
                defaultMessage: 'Define the rights given to the role',
              })}
              navigationAction={
                // The back link for mobile works differently; it is placed higher up in the DOM.
                <Box display={{ initial: 'none', medium: 'block' }}>
                  <BackButton fallback="../roles" />
                </Box>
              }
            />
            <Layouts.Content>
              <Flex direction="column" alignItems="stretch" gap={6}>
                {isReadOnly && role.readOnlyReason ? (
                  <ReadOnlyAlert
                    variant="default"
                    closeLabel={formatMessage({
                      id: 'app.utils.close-label',
                      defaultMessage: 'Close',
                    })}
                  >
                    {role.readOnlyReason}
                  </ReadOnlyAlert>
                ) : null}
                {id && isTwoFactorRequiredFor?.(id) ? (
                  <RequirementAlert
                    variant="default"
                    // Not dismissible: the design-system `Alert` always renders its close button, so
                    // it is hidden below. `closeLabel` is required by the type.
                    closeLabel={formatMessage({ id: 'global.close', defaultMessage: 'Close' })}
                    action={
                      <Link tag={NavLink} to="/settings/security" isExternal={false}>
                        {formatMessage({
                          id: 'Settings.roles.form.mfa.alert.action',
                          defaultMessage: 'Go to Security settings',
                        })}
                      </Link>
                    }
                  >
                    {formatMessage({
                      id: 'Settings.roles.form.mfa.alert',
                      defaultMessage:
                        'Users with this role must set up two-factor authentication. Change this in Settings › Security.',
                    })}
                  </RequirementAlert>
                ) : null}
                <RoleForm
                  disabled={isFormDisabled}
                  errors={errors}
                  values={values}
                  onChange={handleChange}
                  onBlur={handleBlur}
                  role={role}
                />
                <Box shadow="filterShadow" hasRadius>
                  <Permissions
                    isFormDisabled={isFormDisabled}
                    onLocaleValidationChange={setHasLocaleValidationErrors}
                    permissions={permissions}
                    permissionsAreStored
                    ref={permissionsRef}
                    layout={permissionsLayout}
                    userPermissions={isCurrentUserSuperAdmin ? undefined : currentUserPermissions}
                  />
                </Box>
              </Flex>
            </Layouts.Content>
          </form>
        )}
      </Formik>
    </Main>
  );
};

// The reason stays while the role is read-only: hide the close button, as the Releases limit alert does
const ReadOnlyAlert = styled(Alert)`
  button {
    display: none;
  }
`;

const ProtectedEditPage = () => {
  const permissions = useTypedSelector(
    (state) => state.admin_app.permissions.settings?.roles.update
  );

  return (
    <Page.Protect permissions={permissions}>
      <EditPage />
    </Page.Protect>
  );
};

export { EditPage, ProtectedEditPage };
export type { EditRoleFormValues };
