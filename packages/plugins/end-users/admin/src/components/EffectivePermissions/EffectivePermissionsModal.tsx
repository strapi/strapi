import * as React from 'react';

import {
  Accordion,
  Alert,
  Badge,
  Button,
  Flex,
  Loader,
  Modal,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tooltip,
  Tr,
  Typography,
} from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { DATA_ACTIONS, FIELD_ACTIONS } from '../../../../shared/contracts/permissions';
import { summarize } from '../../pages/Conditions/utils/summarize';
import { ACTION_MESSAGES } from '../../pages/Roles/utils/actionLabels';
import { useGetBuilderLayoutQuery, useGetConditionsQuery } from '../../services/conditions';
import { useGetEffectivePermissionsQuery } from '../../services/effectivePermissions';
import { useGetPermissionLayoutQuery } from '../../services/permissions';
import { useLazyGetRoleQuery } from '../../services/roles';
import { getTranslation } from '../../utils/getTranslation';

import type { ConditionListItem, BuilderLayout } from '../../../../shared/contracts/conditions';
import type { DataAction, PermissionRow } from '../../../../shared/contracts/permissions';
import type { EffectivePermissionsRole } from '../../../../shared/contracts/user-security';

/**
 * What each of the roles a user holds grants, by the action it names. Each role is read on its own
 * (one request per role, all at once): the user's own answer combines the roles, so it can't say
 * which one a grant comes from. The roles are read fresh each time the modal opens, never from the
 * cache, so what is read now is what is shown now. A role that can't be read counts as granting
 * nothing, so it is not named as the source of any grant.
 */
const useRoleRows = (roles: EffectivePermissionsRole[] | undefined) => {
  const [loadRole] = useLazyGetRoleQuery();
  const [rowsByRole, setRowsByRole] = React.useState<Record<string, PermissionRow[]>>({});

  React.useEffect(() => {
    let cancelled = false;

    Promise.all(
      (roles ?? []).map(async ({ documentId }) => {
        const { data } = await loadRole(documentId, false);

        return [documentId, data?.permissions ?? []] as const;
      })
    )
      .then((loaded) => {
        if (!cancelled) {
          setRowsByRole(Object.fromEntries(loaded));
        }
      })
      .catch(() => {
        // A role that can't be loaded leaves the rows as they were; there is nothing to show for it
      });

    return () => {
      cancelled = true;
    };
  }, [roles, loadRole]);

  return rowsByRole;
};

interface ConditionLineProps {
  name: string;
  conditions: Map<string, ConditionListItem>;
  builderLayout: BuilderLayout | undefined;
}

/** A condition by its name, and for a builder condition what it says in plain English */
const ConditionLine = ({ name, conditions, builderLayout }: ConditionLineProps) => {
  const { formatMessage } = useIntl();
  const condition = conditions.get(name);

  if (!condition) {
    return <Typography variant="omega">{name}</Typography>;
  }

  const sentences =
    condition.builder && builderLayout
      ? summarize(condition.builder, builderLayout, (message, values) =>
          formatMessage(message, values)
        )
      : [];

  return (
    <Flex direction="column" alignItems="flex-start" gap={1}>
      <Typography variant="omega">{condition.displayName}</Typography>
      {sentences.map((sentence) => (
        <Typography key={sentence} variant="pi" textColor="neutral600">
          {sentence}
        </Typography>
      ))}
    </Flex>
  );
};

/** How many fields a row names before the rest hide behind `+N more` */
const FIELDS_SHOWN = 3;

/** The first fields of a row, and a tooltip with all of them when there are more */
const FieldList = ({ fields }: { fields: string[] }) => {
  const { formatMessage } = useIntl();

  if (fields.length <= FIELDS_SHOWN) {
    return <Typography>{fields.join(', ')}</Typography>;
  }

  return (
    <Typography>
      {fields.slice(0, FIELDS_SHOWN).join(', ')}{' '}
      <Tooltip description={fields.join(', ')}>
        <Typography
          tag="span"
          textColor="neutral600"
          tabIndex={0}
          style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3 }}
        >
          {formatMessage(
            {
              id: getTranslation('effective-permissions.more-fields'),
              defaultMessage: '+{count} more',
            },
            { count: fields.length - FIELDS_SHOWN }
          )}
        </Typography>
      </Tooltip>
    </Typography>
  );
};

const byActionOrder = (a: string, b: string) => {
  const rank = (action: string) => {
    const index = DATA_ACTIONS.indexOf(action as DataAction);

    return index === -1 ? DATA_ACTIONS.length : index;
  };

  return rank(a) - rank(b) || a.localeCompare(b);
};

const Content = ({ documentId }: { documentId: string }) => {
  const { formatMessage } = useIntl();
  const { data, isLoading, isError } = useGetEffectivePermissionsQuery(documentId);
  const { data: layout } = useGetPermissionLayoutQuery();
  const { data: conditionList } = useGetConditionsQuery();
  const { data: builderLayout } = useGetBuilderLayoutQuery();
  const rowsByRole = useRoleRows(data?.roles);

  const labels = React.useMemo(
    () => new Map((layout?.contentTypes ?? []).map(({ uid, label }) => [uid, label])),
    [layout]
  );
  const conditions = React.useMemo(
    () => new Map((conditionList ?? []).map((condition) => [condition.name, condition])),
    [conditionList]
  );

  if (isLoading) {
    return <Loader>{formatMessage({ id: 'app.utils.loading', defaultMessage: 'Loading' })}</Loader>;
  }

  if (isError || !data) {
    return (
      <Alert
        variant="danger"
        closeLabel={formatMessage({ id: 'global.close', defaultMessage: 'Close' })}
      >
        {formatMessage({
          id: getTranslation('effective-permissions.error'),
          defaultMessage: "This user's permissions could not be loaded. Close and try again.",
        })}
      </Alert>
    );
  }

  /** The names of the roles whose rows grant the action, none for a role that could not be read */
  const rolesGranting = (uid: string, action: string) => {
    const granting = data.roles.filter(({ documentId: roleId }) =>
      (rowsByRole[roleId] ?? []).some((row) => row.action === `${uid}.${action}`)
    );

    return granting.map(({ name }) => name);
  };

  const subjects = Object.entries(data.subjects).sort(([a], [b]) =>
    (labels.get(a) ?? a).localeCompare(labels.get(b) ?? b)
  );

  return (
    <Flex direction="column" alignItems="stretch" gap={6}>
      {data.roles.length === 0 ? (
        <Typography textColor="neutral600">
          {formatMessage({
            id: getTranslation('effective-permissions.no-roles'),
            defaultMessage: 'This user has no role and cannot access any content.',
          })}
        </Typography>
      ) : (
        <Flex gap={2} wrap="wrap" alignItems="center">
          <Typography variant="pi" fontWeight="semiBold" textColor="neutral600">
            {formatMessage({
              id: getTranslation('effective-permissions.roles'),
              defaultMessage: 'Roles',
            })}
          </Typography>
          {data.roles.map(({ documentId: roleId, name }) => (
            <Badge key={roleId} textTransform="none">
              {name}
            </Badge>
          ))}
        </Flex>
      )}
      {subjects.length === 0 && data.roles.length > 0 && (
        <Typography textColor="neutral600">
          {formatMessage({
            id: getTranslation('effective-permissions.none'),
            defaultMessage: "None of this user's roles gives access to any content.",
          })}
        </Typography>
      )}
      <Accordion.Root defaultValue={subjects[0]?.[0]} collapsible>
        {subjects.map(([uid, actions]) => {
          const label = labels.get(uid) ?? uid;

          return (
            <Accordion.Item key={uid} value={uid}>
              <Accordion.Header>
                <Accordion.Trigger>{label}</Accordion.Trigger>
              </Accordion.Header>
              <Accordion.Content>
                {/* Fixed columns, so Fields, From role and Conditions start at the same place in every content type */}
                <Table
                  colCount={5}
                  rowCount={Object.keys(actions).length + 1}
                  style={{ tableLayout: 'fixed' }}
                >
                  <Thead>
                    <Tr>
                      {[
                        {
                          id: getTranslation('effective-permissions.action'),
                          defaultMessage: 'Action',
                          width: '15.6%',
                        },
                        {
                          id: getTranslation('effective-permissions.fields'),
                          defaultMessage: 'Fields',
                          width: '24.4%',
                        },
                        {
                          id: getTranslation('effective-permissions.from'),
                          defaultMessage: 'From role',
                          width: '17.3%',
                        },
                        {
                          id: getTranslation('effective-permissions.conditions'),
                          defaultMessage: 'Conditions',
                          width: '23.1%',
                        },
                        {
                          id: getTranslation('effective-permissions.depth'),
                          defaultMessage: 'Populate depth',
                          width: '19.5%',
                        },
                      ].map(({ width, ...header }) => (
                        <Th key={header.id} style={{ width }}>
                          <Typography variant="sigma" textColor="neutral600">
                            {formatMessage(header)}
                          </Typography>
                        </Th>
                      ))}
                    </Tr>
                  </Thead>
                  <Tbody>
                    {Object.entries(actions)
                      .sort(([a], [b]) => byActionOrder(a, b))
                      .map(([action, held]) => {
                        const from = rolesGranting(uid, action);
                        const message = ACTION_MESSAGES[action as DataAction];

                        return (
                          <Tr key={action}>
                            <Td>
                              <Typography fontWeight="bold">
                                {message ? formatMessage(message) : action}
                              </Typography>
                            </Td>
                            <Td>
                              {!FIELD_ACTIONS.includes(action as DataAction) ? (
                                // Fields don't apply to Delete or Publish: "every field" would mean nothing
                                <Typography textColor="neutral600">—</Typography>
                              ) : held.fields === null ? (
                                <Typography>
                                  {formatMessage({
                                    id: getTranslation('effective-permissions.every-field'),
                                    defaultMessage: 'Every field',
                                  })}
                                </Typography>
                              ) : held.fields.length === 0 ? (
                                <Typography>
                                  {formatMessage({
                                    id: getTranslation('effective-permissions.no-field'),
                                    defaultMessage: 'No field',
                                  })}
                                </Typography>
                              ) : (
                                <FieldList fields={held.fields} />
                              )}
                            </Td>
                            <Td>
                              <Typography>{from.length > 0 ? from.join(', ') : '-'}</Typography>
                            </Td>
                            <Td>
                              {held.conditions.length === 0 ? (
                                <Typography textColor="neutral600">
                                  {formatMessage({
                                    id: getTranslation('effective-permissions.unconditional'),
                                    defaultMessage: 'Always',
                                  })}
                                </Typography>
                              ) : (
                                <Flex direction="column" alignItems="flex-start" gap={2}>
                                  {held.conditions.map((name) => (
                                    <ConditionLine
                                      key={name}
                                      name={name}
                                      conditions={conditions}
                                      builderLayout={builderLayout}
                                    />
                                  ))}
                                </Flex>
                              )}
                            </Td>
                            <Td>
                              {!FIELD_ACTIONS.includes(action as DataAction) ? (
                                // Neither Delete nor Publish reads related content
                                <Typography textColor="neutral600">—</Typography>
                              ) : (
                                <Typography>
                                  {held.populateDepth === null
                                    ? formatMessage({
                                        id: getTranslation('effective-permissions.unlimited'),
                                        defaultMessage: 'Unlimited',
                                      })
                                    : formatMessage(
                                        {
                                          id: getTranslation('effective-permissions.levels'),
                                          defaultMessage:
                                            '{count, plural, one {# level} other {# levels}}',
                                        },
                                        { count: held.populateDepth }
                                      )}
                                </Typography>
                              )}
                            </Td>
                          </Tr>
                        );
                      })}
                  </Tbody>
                </Table>
              </Accordion.Content>
            </Accordion.Item>
          );
        })}
      </Accordion.Root>
    </Flex>
  );
};

interface EffectivePermissionsModalProps {
  /** The end user whose permissions are shown */
  documentId: string;
  open: boolean;
  onClose: () => void;
}

/**
 * What one end user can do through the Content API: per content type the actions they hold, from
 * which role, with the fields, the conditions (a builder condition in plain English) and the
 * populate depth of each. Nothing is read while it is closed.
 */
const EffectivePermissionsModal = ({
  documentId,
  open,
  onClose,
}: EffectivePermissionsModalProps) => {
  const { formatMessage } = useIntl();

  return (
    <Modal.Root
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
    >
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>
            {formatMessage({
              id: getTranslation('effective-permissions.title'),
              defaultMessage: 'What this user can access',
            })}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>{open && <Content documentId={documentId} />}</Modal.Body>
        <Modal.Footer>
          <Modal.Close>
            <Button variant="tertiary">
              {formatMessage({ id: 'global.close', defaultMessage: 'Close' })}
            </Button>
          </Modal.Close>
        </Modal.Footer>
      </Modal.Content>
    </Modal.Root>
  );
};

export { EffectivePermissionsModal };
export type { EffectivePermissionsModalProps };
