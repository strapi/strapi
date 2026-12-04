import * as React from 'react';

import {
  Page,
  Form,
  useAuth,
  useRBAC,
  useNotification,
  useQueryParams,
  tours,
  Layouts,
  useIsDesktop,
  useIsMobile,
} from '@strapi/admin/strapi-admin';
import { Grid, Tabs, Box, ScrollArea, EmptyStateLayout } from '@strapi/design-system';
import { EmptyDocuments } from '@strapi/icons/symbols';
import { useIntl } from 'react-intl';
import { useLocation, useParams } from 'react-router-dom';
import { styled } from 'styled-components';

import { ActionsDrawer } from '../../components/ActionsDrawer';
import { SINGLE_TYPES } from '../../constants/collections';
import { PERMISSIONS } from '../../constants/plugin';
import { DocumentRBAC, useDocumentRBAC } from '../../features/DocumentRBAC';
import { I18nSharedFieldsLock } from '../../features/I18nSharedFieldsLock';
import { useDoc, type UseDocument } from '../../hooks/useDocument';
import { useDocumentLayout } from '../../hooks/useDocumentLayout';
import { useLazyComponents } from '../../hooks/useLazyComponents';
import { useOnce } from '../../hooks/useOnce';
import {
  PersistentQueryConfig,
  usePersistentPartialQueryParams,
} from '../../hooks/usePersistentQueryParams';
import { getTranslation } from '../../utils/translations';
import { createYupSchema } from '../../utils/validation';

import { Blocker } from './components/Blocker';
import { FormLayout } from './components/FormLayout';
import { Header } from './components/Header';
import { Panels, PanelsProvider, usePanelsContext, ActionsPanelContent } from './components/Panels';
import { handleInvisibleAttributes } from './utils/data';
import { getPublishValidationErrors } from './utils/forms';

/* -------------------------------------------------------------------------------------------------
 * EditViewPage
 * -----------------------------------------------------------------------------------------------*/

const EditViewPage = () => {
  const location = useLocation();
  const [
    {
      query: { status, plugins },
    },
    setQuery,
  ] = useQueryParams<{
    status: 'draft' | 'published';
    plugins?: { i18n?: { locale?: string } };
  }>({
    status: 'draft',
  });

  const activeLocale = plugins?.i18n?.locale;
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const isDesktop = useIsDesktop();
  const isMobile = useIsMobile();
  const visiblePanels = usePanelsContext('Panels', (s) => s.visiblePanels);
  const drawerHasContent = visiblePanels.length > 0;

  const persistentQueryConfigs: PersistentQueryConfig = React.useMemo(
    () => ({
      STRAPI_LOCALE: {
        paths: ['plugins.i18n.locale'],
        scoped: false,
      },
    }),
    []
  );

  const { isHydrated } = usePersistentPartialQueryParams(persistentQueryConfigs);

  const doc = useDoc({ skip: !isHydrated });
  const {
    document,
    meta,
    isLoading: isLoadingDocument,
    schema,
    components,
    collectionType,
    id,
    model,
    hasError,
    getTitle,
    getInitialFormValues,
  } = doc;

  const hasDraftAndPublished = schema?.options?.draftAndPublish ?? false;

  useOnce(() => {
    /**
     * We only ever want to fire the notification once otherwise
     * whenever the app re-renders it'll pop up regardless of
     * what we do because the state comes from react-router-dom
     */
    if (location?.state && 'error' in location.state) {
      toggleNotification({
        type: 'danger',
        message: location.state.error,
        timeout: 5000,
      });
    }
  });

  const isLoadingActionsRBAC = useDocumentRBAC('EditViewPage', (state) => state.isLoading);
  /**
   * Any create permission on the model, whatever its locales or conditions, as the server checks it
   * (it ignores a permission on no field). `canCreate` only covers the current locale, so a user
   * who can create the entry in another locale keeps the form and its locale picker.
   * One gap: the server drops a permission whose conditions are all false for this user, which
   * still counts here. Such a user gets the form, and saving it answers 403.
   */
  const hasCreatePermission = useAuth('EditViewPage', (state) =>
    state.permissions.some(
      (permission) =>
        permission.action === 'plugin::content-manager.explorer.create' &&
        permission.subject === model &&
        !(Array.isArray(permission.properties?.fields) && permission.properties.fields.length === 0)
    )
  );

  const isSingleType = collectionType === SINGLE_TYPES;

  /**
   * single-types don't current have an id, but because they're a singleton
   * we can simply use the update operation to continuously update the same
   * document with varying params.
   */
  const isCreatingDocument = !id && !isSingleType;

  const {
    isLoading: isLoadingLayout,
    edit: {
      layout,
      settings: { mainField },
    },
  } = useDocumentLayout(model);
  const pageTitle = getTitle(mainField);

  const { isLazyLoading } = useLazyComponents([]);

  const isLoading = !isHydrated || isLoadingDocument || isLoadingLayout || isLazyLoading;

  const initialValues = getInitialFormValues(isCreatingDocument);
  // Remount (key) so unlock cannot flash on the next locale/document before the effect runs.
  const sharedFieldsLockKey = `${id ?? 'create'}:${activeLocale ?? 'default'}`;

  if (isLoadingActionsRBAC || (isLoading && !document?.documentId)) {
    return <Page.Loading />;
  }

  if (!initialValues || hasError) {
    return <Page.Error />;
  }

  // A single type nobody created yet: a user who cannot create it has nothing to read or edit
  if (isSingleType && !document && !hasCreatePermission) {
    return (
      <Page.Main>
        <Page.Title>{pageTitle}</Page.Title>
        <Layouts.Header title={pageTitle} />
        <Layouts.Content>
          <EmptyStateLayout
            content={formatMessage({
              id: getTranslation('containers.edit.single-type.not-created'),
              defaultMessage: 'This entry has not been created yet.',
            })}
            hasRadius
            icon={<EmptyDocuments width="16rem" />}
            shadow="tableShadow"
          />
        </Layouts.Content>
      </Page.Main>
    );
  }

  const handleTabChange = (status: string) => {
    if (status === 'published' || status === 'draft') {
      setQuery({ status }, 'push', true);
    }
  };

  return (
    <Page.Main>
      <Page.Title>{pageTitle}</Page.Title>
      <I18nSharedFieldsLock key={sharedFieldsLockKey}>
        {isSingleType && (
          <tours.contentManager.Introduction>
            {/* Invisible Anchor */}
            <Box />
          </tours.contentManager.Introduction>
        )}
        <Form
          key={`${collectionType}:${model}:${id ?? 'create'}:${activeLocale ?? 'default'}`}
          disabled={hasDraftAndPublished && status === 'published'}
          initialValues={initialValues}
          method={isCreatingDocument ? 'POST' : 'PUT'}
          validate={(values: Record<string, unknown>, options: Record<string, string>) => {
            // removes hidden fields from the validation
            // this is necessary because the yup schema doesn't know about the visibility conditions
            // and we don't want to validate fields that are not visible
            const { data: cleanedValues, removedAttributes } = handleInvisibleAttributes(values, {
              schema,
              initialValues,
              components,
            });

            const yupSchema = createYupSchema(schema?.attributes, components, {
              status,
              removedAttributes,
              ...options,
            });

            return yupSchema.validate(cleanedValues, { abortEarly: false });
          }}
          initialErrors={
            location?.state?.forceValidation
              ? getPublishValidationErrors(initialValues, { schema, components })
              : {}
          }
        >
          <>
            <Header
              isCreating={isCreatingDocument}
              status={hasDraftAndPublished ? getDocumentStatus(document, meta) : undefined}
              title={pageTitle}
            />
            <Layouts.Content>
              <Tabs.Root variant="simple" value={status} onValueChange={handleTabChange}>
                <Tabs.List
                  aria-label={formatMessage({
                    id: getTranslation('containers.edit.tabs.label'),
                    defaultMessage: 'Document status',
                  })}
                >
                  {hasDraftAndPublished ? (
                    <>
                      <StatusTab value="draft">
                        {formatMessage({
                          id: getTranslation('containers.edit.tabs.draft'),
                          defaultMessage: 'draft',
                        })}
                      </StatusTab>
                      <StatusTab
                        disabled={!meta || meta.availableStatus.length === 0}
                        value="published"
                      >
                        {formatMessage({
                          id: getTranslation('containers.edit.tabs.published'),
                          defaultMessage: 'published',
                        })}
                      </StatusTab>
                    </>
                  ) : null}
                </Tabs.List>
                <Grid.Root
                  paddingTop={{
                    initial: 6,
                    medium: 4,
                    large: 8,
                  }}
                  gap={4}
                >
                  <Grid.Item col={9} xs={12} direction="column" alignItems="stretch">
                    <Tabs.Content value="draft">
                      <tours.contentManager.Fields>
                        <Box />
                      </tours.contentManager.Fields>
                      <FormLayout layout={layout} document={doc} hasBackground={!isMobile} />
                    </Tabs.Content>
                    <Tabs.Content value="published">
                      <FormLayout layout={layout} document={doc} hasBackground={!isMobile} />
                    </Tabs.Content>
                  </Grid.Item>
                  {isDesktop && (
                    <Grid.Item col={3} direction="column" alignItems="stretch">
                      <StickyPanels>
                        <Panels actionsOnly />
                        <ScrollingPanels>
                          <Panels withActions={false} />
                        </ScrollingPanels>
                      </StickyPanels>
                    </Grid.Item>
                  )}
                </Grid.Root>
              </Tabs.Root>
              {!isDesktop && (
                <>
                  <ActionsDrawer.Root hasContent={drawerHasContent} hasSideNav>
                    <ActionsDrawer.Overlay />
                    <ActionsDrawer.Header>
                      <ActionsPanelContent />
                    </ActionsDrawer.Header>
                    <ActionsDrawer.Content>
                      <Panels withActions={false} />
                    </ActionsDrawer.Content>
                  </ActionsDrawer.Root>
                </>
              )}
            </Layouts.Content>
            <Blocker />
          </>
        </Form>
      </I18nSharedFieldsLock>
    </Page.Main>
  );
};

const StatusTab = styled(Tabs.Trigger)`
  text-transform: uppercase;
`;

const StickyPanels = styled.div`
  position: sticky;
  top: ${({ theme }) => theme.spaces[4]};
  max-height: calc(100dvh - 2 * ${({ theme }) => theme.spaces[4]});
  margin-bottom: calc(${({ theme }) => theme.spaces[4]} - ${({ theme }) => theme.spaces[10]});
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.spaces[2]};
`;

const ScrollingPanels = styled(ScrollArea)`
  flex: 1 1 auto;
  min-height: 0;
  height: auto;

  [data-radix-scroll-area-viewport] {
    position: relative;
  }

  [data-radix-scroll-area-viewport] > div {
    display: block !important;
  }
`;

/**
 * @internal
 * @description Returns the status of the document where its latest state takes priority,
 * this typically will be "published" unless a user has edited their draft in which we should
 * display "modified".
 */
const getDocumentStatus = (
  document: ReturnType<UseDocument>['document'],
  meta: ReturnType<UseDocument>['meta']
): 'draft' | 'published' | 'modified' => {
  const docStatus = document?.status;
  const statuses = meta?.availableStatus ?? [];

  /**
   * Creating an entry
   */
  if (!docStatus) {
    return 'draft';
  }

  /**
   * We're viewing a draft, but the document could have a published version
   */
  if (docStatus === 'draft' && statuses.find((doc) => doc.publishedAt !== null)) {
    return 'published';
  }

  return docStatus;
};

/* -------------------------------------------------------------------------------------------------
 * ProtectedEditViewPage
 * -----------------------------------------------------------------------------------------------*/

const ProtectedEditViewPage = () => {
  const { slug = '' } = useParams<{
    slug: string;
  }>();
  const {
    permissions = [],
    isLoading,
    error,
  } = useRBAC(
    PERMISSIONS.map((action) => ({
      action,
      subject: slug,
    }))
  );

  if (isLoading) {
    return <Page.Loading />;
  }

  if (error || !slug) {
    return <Page.Error />;
  }

  return (
    <Page.Protect permissions={permissions}>
      {({ permissions }) => (
        <DocumentRBAC permissions={permissions}>
          <PanelsProvider>
            <EditViewPage />
          </PanelsProvider>
        </DocumentRBAC>
      )}
    </Page.Protect>
  );
};

export { EditViewPage, ProtectedEditViewPage, getDocumentStatus };
