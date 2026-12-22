import * as React from 'react';

import { useAuth, useNotification, useQueryParams } from '@strapi/admin/strapi-admin';
import {
  Alert,
  Box,
  Button,
  Dialog,
  Flex,
  LinkButton,
  Modal,
  TextButton,
  Typography,
} from '@strapi/design-system';
import { Duplicate, Information } from '@strapi/icons';
import { stringify } from 'qs';
import { useIntl, type IntlShape } from 'react-intl';
import { NavLink, useNavigate } from 'react-router-dom';
import { styled } from 'styled-components';

import { SINGLE_TYPES } from '../../../constants/collections';
import { useDocumentRBAC } from '../../../features/DocumentRBAC';
import { useContentTypeSchema } from '../../../hooks/useContentTypeSchema';
import {
  useAutoCloneDocumentAllLocalesMutation,
  useAutoCloneDocumentMutation,
  useGetI18nLocalesQuery,
} from '../../../services/documents';
import { isBaseQueryError } from '../../../utils/api';
import { getDocumentLocales, getProhibitedCloningFields } from '../../../utils/clone';
import { isObject } from '../../../utils/objects';
import { getTranslation } from '../../../utils/translations';

import { AutoCloneFailureModalBody } from './AutoCloneFailureModal';

import type {
  AutoCloneAllLocales,
  ProhibitedCloningField,
} from '../../../../../shared/contracts/collection-types';
import type { DocumentActionComponent } from '../../../content-manager';
import type { InternalDocumentActionDescription } from '../../EditView/components/DocumentActions';

const CREATE_ACTION = 'plugin::content-manager.explorer.create';

/**
 * Past this number of skipped locales, the dialog lists them only on demand.
 */
const MAX_INLINE_SKIPPED_LOCALES = 3;

const CLONE_ACTIONS_GROUP = 'clone';

/**
 * Because the icon system is completely broken, we have to do
 * this to remove the fill from the cog.
 */
const StyledDuplicate = styled(Duplicate)`
  path {
    fill: currentColor;
  }
`;

/* -------------------------------------------------------------------------------------------------
 * CloneAction
 * -----------------------------------------------------------------------------------------------*/

const CloneAction: DocumentActionComponent = ({
  collectionType,
  document,
  documentId,
  meta,
  model,
}) => {
  const navigate = useNavigate();
  const { formatMessage } = useIntl();
  const { canCreate } = useDocumentRBAC('CloneAction', ({ canCreate }) => ({ canCreate }));
  const { toggleNotification } = useNotification();
  // Not `useDocumentActions().autoClone`: that module imports the edit view, which imports this one
  const [autoCloneDocument] = useAutoCloneDocumentMutation();
  const [prohibitedFields, setProhibitedFields] = React.useState<ProhibitedCloningField[]>([]);
  const [{ query }] = useQueryParams<{ plugins?: { i18n?: { locale?: string } } }>();
  const [currentLocale, ...otherLocales] = getDocumentLocales(document, meta);
  const { data: locales = [] } = useGetI18nLocalesQuery(undefined, {
    skip: collectionType === SINGLE_TYPES || otherLocales.length === 0,
  });

  if (collectionType === SINGLE_TYPES) {
    return null;
  }

  const description: InternalDocumentActionDescription = {
    disabled: !canCreate || !document?.id,
    group: CLONE_ACTIONS_GROUP,
    icon: <StyledDuplicate />,
    label:
      otherLocales.length > 0
        ? formatMessage(
            {
              id: getTranslation('actions.clone.locale.label'),
              defaultMessage: 'Duplicate entry ({locale})',
            },
            {
              locale:
                locales.find((locale) => locale.code === currentLocale)?.name ?? currentLocale,
            }
          )
        : formatMessage({
            id: getTranslation('actions.clone.label'),
            defaultMessage: 'Duplicate',
          }),
    position: ['header', 'table-row'],
    onClick: async () => {
      if (!documentId) {
        console.error(
          "You're trying to clone a document in the table without an id, this is likely a bug with Strapi. Please open an issue."
        );

        toggleNotification({
          message: formatMessage({
            id: getTranslation('actions.clone.error'),
            defaultMessage: 'An error occurred while trying to clone the document.',
          }),
          type: 'danger',
        });

        return;
      }

      const locale = query.plugins?.i18n?.locale;
      const res = await autoCloneDocument({
        model,
        sourceId: documentId,
        params: locale ? { locale } : undefined,
      });

      if ('data' in res) {
        toggleNotification({
          type: 'success',
          message: formatMessage({
            id: getTranslation('success.record.clone'),
            defaultMessage: 'Cloned document',
          }),
        });

        navigate({
          pathname: `../${collectionType}/${model}/${res.data.data.documentId}`,
          search: stringify({
            plugins: query.plugins,
          }),
        });

        /**
         * We return true because we don't need to show a modal anymore.
         */
        return true;
      }

      if (
        isBaseQueryError(res.error) &&
        res.error.details &&
        typeof res.error.details === 'object' &&
        'prohibitedFields' in res.error.details &&
        Array.isArray(res.error.details.prohibitedFields)
      ) {
        const prohibitedFields = res.error.details.prohibitedFields as ProhibitedCloningField[];

        setProhibitedFields(prohibitedFields);
      }
    },
    dialog: {
      type: 'modal',
      title: formatMessage({
        id: getTranslation('containers.list.autoCloneModal.header'),
        defaultMessage: 'Duplicate',
      }),
      content: <AutoCloneFailureModalBody prohibitedFields={prohibitedFields} />,
      footer: ({ onClose }) => {
        return (
          <Modal.Footer>
            <Button onClick={onClose} variant="tertiary">
              {formatMessage({
                id: 'cancel',
                defaultMessage: 'Cancel',
              })}
            </Button>
            <LinkButton
              tag={NavLink}
              to={{
                pathname: `../${collectionType}/${model}/clone/${documentId}`,
                search: stringify({
                  plugins: query.plugins,
                }),
              }}
            >
              {formatMessage({
                id: getTranslation('containers.list.autoCloneModal.create'),
                defaultMessage: 'Create',
              })}
            </LinkButton>
          </Modal.Footer>
        );
      },
    },
  };

  return description;
};

CloneAction.type = 'clone';
CloneAction.position = ['header', 'table-row'];

/* -------------------------------------------------------------------------------------------------
 * CloneAllLocalesAction
 * -----------------------------------------------------------------------------------------------*/

const CloneAllLocalesAction: DocumentActionComponent = ({
  collectionType,
  document,
  documentId,
  meta,
  model,
}) => {
  const navigate = useNavigate();
  const intl = useIntl();
  const { formatMessage, formatList } = intl;
  const { toggleNotification } = useNotification();
  const [{ query }] = useQueryParams<{ plugins?: { i18n?: { locale?: string } } }>();
  const canCreate = useDocumentRBAC('CloneAllLocalesAction', (state) => state.canCreate);
  const userPermissions = useAuth('CloneAllLocalesAction', (state) => state.permissions);
  const { schema, components } = useContentTypeSchema(model);
  const [autoCloneAllLocales, { isLoading }] = useAutoCloneDocumentAllLocalesMutation();
  const [failure, setFailure] = React.useState<{ locale?: string } | null>(null);
  const [rejectedFields, setRejectedFields] = React.useState<ProhibitedCloningField[]>([]);

  const documentLocales = getDocumentLocales(document, meta);
  const { data: locales = [] } = useGetI18nLocalesQuery(undefined, {
    skip: collectionType === SINGLE_TYPES || !documentId || documentLocales.length < 2,
  });

  const prohibitedFields = React.useMemo(
    () => (schema ? getProhibitedCloningFields(schema.attributes, components) : []),
    [schema, components]
  );

  if (collectionType === SINGLE_TYPES || !documentId || documentLocales.length < 2) {
    return null;
  }

  const [currentLocale] = documentLocales;
  const getLocaleName = (code: string) =>
    locales.find((locale) => locale.code === code)?.name ?? code;

  const createPermissions = userPermissions.filter(
    (permission) => permission.subject === model && permission.action === CREATE_ACTION
  );
  // Same rule as the i18n RBAC middleware: a permission without locales allows them all
  const creatableLocales = documentLocales.filter((locale) =>
    createPermissions.some(
      (permission) =>
        !permission.properties?.locales || permission.properties.locales.includes(locale)
    )
  );
  const skippedLocales = documentLocales.filter((locale) => !creatableLocales.includes(locale));
  const blockingFields = prohibitedFields.length > 0 ? prohibitedFields : rejectedFields;

  const cancelOnlyFooter = (
    <Dialog.Cancel>
      <Button variant="tertiary" fullWidth>
        {formatMessage({
          id: 'app.components.Button.cancel',
          defaultMessage: 'Cancel',
        })}
      </Button>
    </Dialog.Cancel>
  );

  const resetDialog = () => {
    setFailure(null);
    setRejectedFields([]);
  };

  const description: InternalDocumentActionDescription = {
    disabled: createPermissions.length === 0,
    group: CLONE_ACTIONS_GROUP,
    icon: <StyledDuplicate />,
    label: formatMessage({
      id: getTranslation('actions.clone.all-locales.label'),
      defaultMessage: 'Duplicate entry (all locales)',
    }),
    position: ['header', 'table-row'],
    variant: 'default',
  };

  const title = formatMessage({
    id: getTranslation('actions.clone.all-locales.dialog.title'),
    defaultMessage: 'Duplicate in all locales?',
  });

  if (blockingFields.length > 0) {
    const currentLocaleName = getLocaleName(currentLocale);

    return {
      ...description,
      dialog: {
        type: 'dialog',
        title,
        content: (
          <Typography tag="p" variant="omega" textAlign="center">
            {getBlockingFieldsMessage(intl, blockingFields)}
          </Typography>
        ),
        footer: canCreate ? undefined : cancelOnlyFooter,
        confirmLabel: formatMessage(
          {
            id: getTranslation('actions.clone.all-locales.dialog.confirm-locale'),
            defaultMessage: 'Duplicate {locale}',
          },
          { locale: currentLocaleName }
        ),
        onCancel: resetDialog,
        onConfirm: () => {
          resetDialog();
          // Opens what the "can't be duplicated directly" modal would lead to
          navigate({
            pathname: `../${collectionType}/${model}/clone/${documentId}`,
            search: stringify({ plugins: query.plugins }),
          });
        },
      },
    };
  }

  if (!creatableLocales.some((locale) => locale !== currentLocale)) {
    return {
      ...description,
      dialog: {
        type: 'dialog',
        title,
        content: (
          <Typography tag="p" variant="omega" textAlign="center">
            {formatMessage({
              id: getTranslation('actions.clone.all-locales.dialog.no-permission'),
              defaultMessage: 'You do not have permission to create any other locale.',
            })}
          </Typography>
        ),
        footer: cancelOnlyFooter,
      },
    };
  }

  const getSuccessMessage = ({
    clonedLocales,
    skippedLocales: skipped,
  }: AutoCloneAllLocales.Response['meta']) => {
    if (skipped.length === 0) {
      return formatMessage(
        {
          id: getTranslation('actions.clone.all-locales.success'),
          defaultMessage:
            'Entry duplicated in {count, plural, one {# locale} other {# locales}}. All duplicates are drafts.',
        },
        { count: clonedLocales.length }
      );
    }

    if (skipped.length > MAX_INLINE_SKIPPED_LOCALES) {
      return formatMessage(
        {
          id: getTranslation('actions.clone.all-locales.success.skipped-many'),
          defaultMessage:
            'Entry duplicated in {count, plural, one {# locale} other {# locales}}. {skippedCount} locales were skipped: you do not have permission to create them.',
        },
        { count: clonedLocales.length, skippedCount: skipped.length }
      );
    }

    return formatMessage(
      {
        id: getTranslation('actions.clone.all-locales.success.skipped'),
        defaultMessage:
          'Entry duplicated in {count, plural, one {# locale} other {# locales}}. {locales} {skippedCount, plural, one {was} other {were}} skipped: you do not have permission to create {skippedCount, plural, one {it} other {them}}.',
      },
      {
        count: clonedLocales.length,
        locales: formatList(skipped.map(getLocaleName), { type: 'conjunction' }),
        skippedCount: skipped.length,
      }
    );
  };

  const handleConfirm = async () => {
    setFailure(null);

    const res = await autoCloneAllLocales({
      model,
      sourceId: documentId,
      params: { locale: currentLocale },
    });

    if ('error' in res) {
      const details =
        isBaseQueryError(res.error) && isObject(res.error.details) ? res.error.details : {};

      if (Array.isArray(details.prohibitedFields) && details.prohibitedFields.length > 0) {
        setRejectedFields(details.prohibitedFields as ProhibitedCloningField[]);
      } else {
        setFailure({ locale: typeof details.locale === 'string' ? details.locale : undefined });
      }

      return false;
    }

    const { data: clonedDocument, meta: cloneMeta } = res.data;

    toggleNotification({ type: 'success', message: getSuccessMessage(cloneMeta) });
    navigate({
      pathname: `../${collectionType}/${model}/${clonedDocument.documentId}`,
      search: stringify({
        plugins: {
          ...query.plugins,
          i18n: { ...query.plugins?.i18n, locale: clonedDocument.locale },
        },
      }),
    });
  };

  return {
    ...description,
    dialog: {
      type: 'dialog',
      title,
      content: (
        <Flex direction="column" alignItems="stretch" gap={4}>
          {failure ? (
            <Alert
              variant="danger"
              title={formatMessage({
                id: getTranslation('actions.clone.all-locales.dialog.error.title'),
                defaultMessage: 'Nothing was duplicated.',
              })}
            >
              {failure.locale
                ? formatMessage(
                    {
                      id: getTranslation('actions.clone.all-locales.dialog.error.locale'),
                      defaultMessage: '{locale} could not be duplicated. Try again.',
                    },
                    { locale: getLocaleName(failure.locale) }
                  )
                : formatMessage({
                    id: getTranslation('actions.clone.all-locales.dialog.error'),
                    defaultMessage: 'Try again.',
                  })}
            </Alert>
          ) : null}
          <Typography tag="p" variant="omega" textAlign="center">
            {formatMessage(
              {
                id: getTranslation('actions.clone.all-locales.dialog.body'),
                defaultMessage:
                  'The entry will be duplicated in {count, plural, one {# locale} other {# locales}}. All duplicates are drafts.',
              },
              { count: creatableLocales.length }
            )}
          </Typography>
          {skippedLocales.length > 0 ? (
            <SkippedLocales
              locales={skippedLocales.map((code) => ({ code, name: getLocaleName(code) }))}
            />
          ) : null}
        </Flex>
      ),
      confirmLabel: formatMessage({
        id: getTranslation('actions.clone.all-locales.dialog.confirm'),
        defaultMessage: 'Duplicate',
      }),
      loading: isLoading,
      onCancel: resetDialog,
      onConfirm: handleConfirm,
    },
  };
};

CloneAllLocalesAction.type = 'clone';
CloneAllLocalesAction.position = ['header', 'table-row'];

/* -------------------------------------------------------------------------------------------------
 * getBlockingFieldsMessage
 * -----------------------------------------------------------------------------------------------*/

const getBlockingFieldsMessage = (
  { formatMessage, formatList }: IntlShape,
  fields: ProhibitedCloningField[]
) => {
  const listFields = (reason: ProhibitedCloningField[1]) => {
    const paths = fields.filter(([, fieldReason]) => fieldReason === reason);

    return {
      count: paths.length,
      names: formatList(
        paths.map(([path]) => path.join(' › ')),
        { type: 'conjunction' }
      ),
    };
  };

  const unique = listFields('unique');
  const relation = listFields('relation');
  const permission = listFields('permission');

  // Only the server rejects fields for permissions, and only when nothing else blocks the duplicate
  if (permission.count > 0) {
    return formatMessage(
      {
        id: getTranslation('actions.clone.all-locales.dialog.permission'),
        defaultMessage:
          "Your permissions don't allow duplicating every field of {count, plural, one {this list} other {these lists}} ({fields}) in all locales, so each locale has to be duplicated on its own.",
      },
      { count: permission.count, fields: permission.names }
    );
  }

  if (unique.count > 0 && relation.count > 0) {
    return formatMessage(
      {
        id: getTranslation('actions.clone.all-locales.dialog.unique-and-relation'),
        defaultMessage:
          "This content type has {uniqueCount, plural, one {a unique field} other {unique fields}} ({uniqueFields}) and {relationCount, plural, one {a relation} other {relations}} ({relationFields}) that can't be duplicated, so each locale has to be duplicated on its own.",
      },
      {
        uniqueCount: unique.count,
        uniqueFields: unique.names,
        relationCount: relation.count,
        relationFields: relation.names,
      }
    );
  }

  if (relation.count > 0) {
    return formatMessage(
      {
        id: getTranslation('actions.clone.all-locales.dialog.relation'),
        defaultMessage:
          "This content type has {count, plural, one {a relation} other {relations}} ({fields}) that can't be duplicated, so each locale has to be duplicated on its own.",
      },
      { count: relation.count, fields: relation.names }
    );
  }

  return formatMessage(
    {
      id: getTranslation('actions.clone.all-locales.dialog.unique'),
      defaultMessage:
        'This content type has {count, plural, one {a unique field} other {unique fields}} ({fields}), so each locale has to be duplicated on its own.',
    },
    { count: unique.count, fields: unique.names }
  );
};

/* -------------------------------------------------------------------------------------------------
 * SkippedLocales
 * -----------------------------------------------------------------------------------------------*/

const SkippedLocales = ({ locales }: { locales: Array<{ code: string; name: string }> }) => {
  const localeNames = locales.map(({ name }) => name);
  const { formatMessage, formatList } = useIntl();
  const [isExpanded, setIsExpanded] = React.useState(false);
  const toggleRef = React.useRef<HTMLButtonElement>(null);
  const hasToggled = React.useRef(false);

  // The toggle that was pressed unmounts: the focus goes to the one that replaces it
  React.useEffect(() => {
    if (hasToggled.current) {
      toggleRef.current?.focus();
    }
  }, [isExpanded]);

  const toggle = () => {
    hasToggled.current = true;
    setIsExpanded((expanded) => !expanded);
  };

  if (localeNames.length <= MAX_INLINE_SKIPPED_LOCALES) {
    return (
      <SkippedLocalesNotice>
        {formatMessage(
          {
            id: getTranslation('actions.clone.all-locales.dialog.skipped'),
            defaultMessage:
              '{locales} will be skipped. You do not have permission to create {count, plural, one {it} other {them}}.',
          },
          {
            count: localeNames.length,
            locales: formatList(localeNames, { type: 'conjunction' }),
          }
        )}
      </SkippedLocalesNotice>
    );
  }

  if (!isExpanded) {
    return (
      <SkippedLocalesNotice>
        {formatMessage(
          {
            id: getTranslation('actions.clone.all-locales.dialog.skipped-collapsed'),
            defaultMessage:
              '{locales} <more>+ {count} more</more> will be skipped. You do not have permission to create them.',
          },
          {
            count: localeNames.length - MAX_INLINE_SKIPPED_LOCALES,
            locales: formatList(localeNames.slice(0, MAX_INLINE_SKIPPED_LOCALES), {
              type: 'unit',
            }),
            more: (chunks: React.ReactNode) => (
              <TextButton
                ref={toggleRef}
                aria-expanded={false}
                display="inline-flex"
                onClick={toggle}
              >
                {chunks}
              </TextButton>
            ),
          }
        )}
      </SkippedLocalesNotice>
    );
  }

  return (
    <Flex direction="column" alignItems="center" gap={2}>
      <SkippedLocalesNotice>
        {formatMessage(
          {
            id: getTranslation('actions.clone.all-locales.dialog.skipped-expanded'),
            defaultMessage:
              '{count} locales will be skipped. You do not have permission to create them:',
          },
          { count: localeNames.length }
        )}
      </SkippedLocalesNotice>
      <Box
        tag="ul"
        // Scrollable, so it has to be reachable with the keyboard
        tabIndex={0}
        aria-label={formatMessage({
          id: getTranslation('actions.clone.all-locales.dialog.skipped-list'),
          defaultMessage: 'Skipped locales',
        })}
        width="100%"
        maxHeight="16rem"
        overflow="auto"
        background="neutral100"
        borderColor="neutral200"
        hasRadius
        paddingTop={2}
        paddingBottom={2}
        paddingLeft={3}
        paddingRight={3}
      >
        {locales.map(({ code, name }) => (
          <Box tag="li" key={code} paddingTop="2px" paddingBottom="2px">
            <Typography variant="pi">{name}</Typography>
          </Box>
        ))}
      </Box>
      <TextButton ref={toggleRef} aria-expanded onClick={toggle}>
        {formatMessage({
          id: getTranslation('actions.clone.all-locales.dialog.show-less'),
          defaultMessage: 'Show less',
        })}
      </TextButton>
    </Flex>
  );
};

const SkippedLocalesNotice = ({ children }: { children: React.ReactNode }) => (
  <Flex gap={2} justifyContent="center" alignItems="flex-start">
    <Box paddingTop="1px">
      <Information aria-hidden width="1.4rem" height="1.4rem" fill="neutral600" />
    </Box>
    <Typography variant="pi" textColor="neutral600">
      {children}
    </Typography>
  </Flex>
);

export { CloneAction, CloneAllLocalesAction };
