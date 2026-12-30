import * as React from 'react';

import {
  useStrapiApp,
  useNotification,
  useAppInfo,
  useFetchClient,
  useAuth,
  adminApi,
  useGuidedTour,
  GUIDED_TOUR_REQUIRED_ACTIONS,
} from '@strapi/admin/strapi-admin';
import groupBy from 'lodash/groupBy';
import isEqual from 'lodash/isEqual';
import mapValues from 'lodash/mapValues';
import omit from 'lodash/omit';
import uniq from 'lodash/uniq';
import { useIntl } from 'react-intl';
import { useSelector, useDispatch } from 'react-redux';
import { useLocation } from 'react-router-dom';

import { getTrad } from '../../utils/getTrad';
import { useAutoReloadOverlayBlocker } from '../AutoReloadOverlayBlocker';
import { useCTBTracking } from '../CTBSession/ctbSession';
import { useCTBSession } from '../CTBSession/useCTBSession';
import { useFormModalNavigation } from '../FormModalNavigation/useFormModalNavigation';

import { DataManagerContext, type DataManagerContextValue } from './DataManagerContext';
import { actions, initialState, type State } from './reducer';
import {
  RenameMigrationModal,
  applyRenameDecisions,
  collectPendingRenames,
  filterRenamesByAcceptedChains,
  shouldPromptForRenamesBeforeSave,
  toPendingRename,
  type AttributeRenameMigrationMode,
  type PendingRename,
} from './RenameMigrationModal';
import { useServerRestartWatcher } from './useServerRestartWatcher';
import { sortContentType, stateToRequestData } from './utils/cleanData';
import { fromServerFile, generateGroupId } from './utils/contentStructure';
import { groupRenameChains } from './utils/groupRenameChains';
import { resolveAfterEditRenameConsent } from './utils/resolveAfterEditRenameConsent';
import { retrieveComponentsThatHaveComponents } from './utils/retrieveComponentsThatHaveComponents';
import { retrieveNestedComponents } from './utils/retrieveNestedComponents';
import { retrieveSpecificInfoFromComponents } from './utils/retrieveSpecificInfoFromComponents';
import {
  namesOfChains,
  splitChainsByInheritedConsent,
} from './utils/splitChainsByInheritedConsent';

import type { AnyAttribute, Component, ContentTypes, ContentType, Components } from '../../types';
import type { FolderSelection } from './utils/contentStructure';
import type { FormAPI } from '../../utils/formAPI';
import type { Internal, Modules } from '@strapi/types';

interface DataManagerProviderProps {
  children: React.ReactNode;
}

/**
 * Including the new folder state in the same payload as create/edit transactions ensures the
 * folder assignment is subject to the same undo/redo operations as the content type mutation
 */
const toFolderAssignment = (folder?: FolderSelection) => {
  if (!folder) {
    return undefined;
  }

  if ('newFolderName' in folder) {
    return { newFolderId: generateGroupId(), newFolderName: folder.newFolderName };
  }

  return { targetGroupId: folder.targetGroupId };
};

type SchemaResponse = {
  data: {
    components: Components;
    contentTypes: ContentTypes;
    contentStructure?: Modules.ContentStructure.ContentStructureFile | null;
    settings?: {
      renameMigrations?: {
        attributes?: AttributeRenameMigrationMode;
      };
      strictRelations?: boolean;
    };
  };
};

type ReservedNamesResponse = DataManagerContextValue['reservedNames'];

const selectState = (state: Record<string, unknown>) =>
  (state['content-type-builder_dataManagerProvider'] || initialState) as State;

/**
 * Tag types registered on the shared `adminApi` instance at runtime by
 * `@strapi/content-manager` via `enhanceEndpoints({ addTagTypes: [...] })`
 * (see packages/core/content-manager/admin/src/services/api.ts).
 *
 * The cast is only required because adminApi's compile-time tag union doesn't see
 * tags added downstream from this side of the dependency graph.
 */
const CONTENT_MANAGER_SCHEMA_CACHE_TAGS = [
  'InitialData',
  'ContentTypesConfiguration',
  'ContentTypeSettings',
  'ComponentConfiguration',
  // Existing cached documents still use the pre-change field names.
  'Document',
] as const;

const invalidateContentManagerSchemaCaches = () =>
  adminApi.util.invalidateTags(CONTENT_MANAGER_SCHEMA_CACHE_TAGS as never);

// A failed fetch and a malformed response can both throw TypeError. Only recognize the
// network failure messages from Chromium, Firefox and WebKit.
const FETCH_NETWORK_ERRORS = new Set([
  'Failed to fetch',
  'NetworkError when attempting to fetch resource.',
  'Load failed',
]);

const DataManagerProvider = ({ children }: DataManagerProviderProps) => {
  const dispatch = useDispatch();
  const state = useSelector(selectState);
  const dispatchGuidedTour = useGuidedTour('DataManagerProvider', (s) => s.dispatch);
  const location = useLocation();
  const { sessionId: ctbSessionId, regenerateSessionId } = useCTBSession();

  const {
    components,
    contentTypes,
    reservedNames,
    initialComponents,
    initialContentTypes,
    contentStructure,
    initialContentStructure,
    isLoading,
  } = state.current;

  const { toggleNotification } = useNotification();
  const { lockAppWithAutoreload, unlockAppWithAutoreload } = useAutoReloadOverlayBlocker();
  const serverRestartWatcher = useServerRestartWatcher();

  const getPlugin = useStrapiApp('DataManagerProvider', (state) => state.getPlugin);
  const plugin = getPlugin('content-type-builder');
  const autoReload = useAppInfo('DataManagerProvider', (state) => state.autoReload);
  const { formatMessage } = useIntl();
  const { trackUsage } = useCTBTracking();
  const refetchPermissions = useAuth('DataManagerProvider', (state) => state.refetchPermissions);
  const { onCloseModal } = useFormModalNavigation();

  const [isSaving, setIsSaving] = React.useState(false);
  const [strictRelations, setStrictRelations] = React.useState(false);
  const previousLocationRef = React.useRef<string | null>(null);

  const renameMigrationModeRef = React.useRef<AttributeRenameMigrationMode>('prompt-before-save');

  // When `modal` mode prompts the user, we hold the pending renames plus the
  // promise resolver here so `saveSchema` can await the decision.
  const [renameModal, setRenameModal] = React.useState<{
    renames: PendingRename[];
    resolve: (_acceptedKeys: Set<string> | null) => void;
  } | null>(null);

  const isModified = React.useMemo(() => {
    return !(
      isEqual(components, initialComponents) &&
      isEqual(contentTypes, initialContentTypes) &&
      isEqual(contentStructure, initialContentStructure)
    );
  }, [
    components,
    contentTypes,
    initialComponents,
    initialContentTypes,
    contentStructure,
    initialContentStructure,
  ]);

  const fetchClient = useFetchClient();

  const isInDevelopmentMode = autoReload;

  const getDataRef = React.useRef<() => Promise<void>>(async () => undefined);

  getDataRef.current = async () => {
    try {
      const [schemaResponse, reservedNamesResponse] = await Promise.all([
        fetchClient.get<SchemaResponse>(`/content-type-builder/schema`),
        fetchClient.get<ReservedNamesResponse>(`/content-type-builder/reserved-names`),
      ]);

      const { components, contentTypes, contentStructure, settings } = schemaResponse.data.data;

      if (settings?.renameMigrations?.attributes) {
        renameMigrationModeRef.current = settings.renameMigrations.attributes;
      }

      setStrictRelations(settings?.strictRelations === true);

      dispatch(
        actions.init({
          components: mapValues(components, (component) => ({
            ...component,
            status: 'UNCHANGED',
          })) as Components,
          contentTypes: mapValues(contentTypes, (contentType) => ({
            ...contentType,
            status: 'UNCHANGED',
          })) as ContentTypes,
          reservedNames: reservedNamesResponse.data,
          contentStructure: fromServerFile(contentStructure),
        })
      );

      dispatch(actions.clearHistory());
    } catch (err) {
      console.error({ err });
      toggleNotification({
        type: 'danger',
        message: formatMessage({ id: 'notification.error', defaultMessage: 'An error occurred' }),
      });
    }
  };

  React.useEffect(() => {
    getDataRef.current();
    previousLocationRef.current = location.pathname;

    return () => {
      // Reload the plugin so the cycle is new again
      dispatch(actions.reloadPlugin());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Detect navigation away and back to CTB to regenerate session
  React.useEffect(() => {
    const currentPath = location.pathname;
    const previousPath = previousLocationRef.current;
    const CTB_PATH = '/plugins/content-type-builder';

    if (previousPath) {
      const isCTBPath = currentPath.includes(CTB_PATH);
      const wasCTBPath = previousPath.includes(CTB_PATH);

      // Regenerate session when returning to CTB after navigating away
      if (!wasCTBPath && isCTBPath) {
        regenerateSessionId();
      }
    }

    previousLocationRef.current = currentPath;
  }, [location.pathname, regenerateSessionId]);

  React.useEffect(() => {
    if (!autoReload) {
      toggleNotification({
        type: 'info',
        message: formatMessage({ id: getTrad('notification.info.autoreaload-disable') }),
      });
    }
  }, [autoReload, toggleNotification, formatMessage]);

  const getAllComponentsThatHaveAComponentInTheirAttributes = (components: Components) => {
    const composWithCompos = retrieveComponentsThatHaveComponents(components);

    return composWithCompos;
  };

  const getAllNestedComponents = (components: Components) => {
    const appNestedCompo = retrieveNestedComponents(components);

    return appNestedCompo;
  };

  const updatePermissions = React.useCallback(async () => {
    await refetchPermissions();
  }, [refetchPermissions]);

  const requestRenameDecision = React.useCallback(async (renames: PendingRename[]) => {
    const acceptedKeys = await new Promise<Set<string> | null>((resolve) => {
      setRenameModal({ renames, resolve });
    });
    setRenameModal(null);

    return acceptedKeys;
  }, []);

  const saveSchema = React.useCallback(async () => {
    setIsSaving(true);

    const PluginForms = plugin?.apis?.forms as FormAPI;

    const mutatedCTs = Object.entries(state.current.contentTypes).reduce(
      (acc, [uid, contentType]) => {
        acc[uid] = PluginForms.mutateContentTypeSchema(
          contentType,
          initialContentTypes[uid]
        ) as ContentType;

        return acc;
      },
      {} as ContentTypes
    );

    const { requestData, trackingEventProperties } = stateToRequestData({
      components: state.current.components,
      contentTypes: mutatedCTs,
      contentStructure: state.current.contentStructure,
      initialContentStructure: state.current.initialContentStructure,
    });

    if (shouldPromptForRenamesBeforeSave(renameMigrationModeRef.current)) {
      const pendingRenames = collectPendingRenames(requestData);

      if (pendingRenames.length > 0) {
        const acceptedKeys = await requestRenameDecision(pendingRenames);

        // The user cancelled the whole save — return to editing untouched.
        if (acceptedKeys === null) {
          setIsSaving(false);
          return;
        }

        applyRenameDecisions(requestData, acceptedKeys);
      }
    }

    // Track that the save button was clicked (includes session ID via useCTBTracking)
    trackUsage('willUpdateCTBSchema', {
      ...trackingEventProperties,
      ctbSessionId,
    });

    const isSendingContentTypes = Object.keys(state.current.contentTypes).length > 0;

    lockAppWithAutoreload();

    let saveAccepted = false;
    try {
      await fetchClient.post(`/content-type-builder/update-schema`, { data: requestData });
      saveAccepted = true;

      if (isSendingContentTypes) {
        // Note: didCreateGuidedTourCollectionType doesn't accept properties
        trackUsage('didCreateGuidedTourCollectionType');
      }

      // Make sure the server has restarted
      await serverRestartWatcher();
      // Generate new session ID after server restart
      regenerateSessionId();
      // refetch and update initial state after the data has been saved
      await getDataRef.current();

      // Update the app's permissions
      await updatePermissions();
      // Refresh content-manager caches that depend on the CT/component schema.
      dispatch(invalidateContentManagerSchemaCaches());

      trackUsage('didUpdateCTBSchema', {
        ...trackingEventProperties,
        success: true,
        ctbSessionId,
      });
    } catch (err) {
      console.error({ err });
      const networkError =
        !saveAccepted && err instanceof TypeError && FETCH_NETWORK_ERRORS.has(err.message);

      toggleNotification({
        type: 'danger',
        message: formatMessage(
          networkError
            ? {
                id: getTrad('notification.error.save-network'),
                defaultMessage:
                  'Could not confirm the save. Check your connection and make sure Strapi is running.',
              }
            : { id: 'notification.error', defaultMessage: 'An error occurred' }
        ),
      });

      trackUsage('didUpdateCTBSchema', {
        ...trackingEventProperties,
        success: false,
        ctbSessionId,
      });
    } finally {
      setIsSaving(false);
      unlockAppWithAutoreload();

      dispatch(adminApi.util.invalidateTags(['GuidedTourMeta', 'HomepageKeyStatistics']));
      dispatchGuidedTour({
        type: 'set_completed_actions',
        payload: [GUIDED_TOUR_REQUIRED_ACTIONS.contentTypeBuilder.createSchema],
      });
    }
  }, [
    ctbSessionId,
    dispatch,
    dispatchGuidedTour,
    fetchClient,
    formatMessage,
    initialContentTypes,
    lockAppWithAutoreload,
    plugin,
    regenerateSessionId,
    requestRenameDecision,
    serverRestartWatcher,
    state,
    toggleNotification,
    trackUsage,
    unlockAppWithAutoreload,
    updatePermissions,
  ]);

  const componentsThatHaveOtherComponentInTheirAttributes = React.useMemo(() => {
    return getAllComponentsThatHaveAComponentInTheirAttributes(components);
  }, [components]);

  const nestedComponents = React.useMemo(() => {
    return getAllNestedComponents(components);
  }, [components]);

  const allComponentsCategories = React.useMemo(() => {
    return retrieveSpecificInfoFromComponents(components, ['category']);
  }, [components]);

  const componentsGroupedByCategory = React.useMemo(() => {
    return groupBy(components, 'category');
  }, [components]);

  const sortedContentTypesList = React.useMemo(() => {
    return sortContentType(contentTypes);
  }, [contentTypes]);

  const context = React.useMemo<DataManagerContextValue>(
    () => ({
      componentsThatHaveOtherComponentInTheirAttributes,
      nestedComponents,
      saveSchema,
      reservedNames,
      components,
      contentTypes,
      initialComponents,
      initialContentTypes,
      contentStructure,
      isSaving,
      isModified,
      isInDevelopmentMode,
      allComponentsCategories,
      componentsGroupedByCategory,
      sortedContentTypesList,
      isLoading,
      attributeRenameMigrationMode: renameMigrationModeRef.current,
      strictRelations,
      addAttribute(payload) {
        dispatch(
          actions.addAttribute({
            ...payload,
            attributeToSet: payload.attributeToSet as AnyAttribute,
          })
        );
      },
      editAttribute(payload) {
        dispatch(
          actions.editAttribute({
            ...payload,
            attributeToSet: payload.attributeToSet as AnyAttribute,
          })
        );
      },
      addCustomFieldAttribute(payload) {
        dispatch(
          actions.addCustomFieldAttribute({
            ...payload,
            attributeToSet: payload.attributeToSet as AnyAttribute,
          })
        );
      },
      editCustomFieldAttribute(payload) {
        dispatch(
          actions.editCustomFieldAttribute({
            ...payload,
            attributeToSet: payload.attributeToSet as AnyAttribute,
          })
        );
      },
      async confirmAttributeRenameMigration({ forTarget, uid, oldName, newName }) {
        if (oldName === newName) {
          return true;
        }

        const schema =
          forTarget === 'contentType'
            ? contentTypes[uid as Internal.UID.ContentType]
            : components[uid as Internal.UID.Component];

        // A field that was never saved has no data to preserve: accept without
        // prompting so neither name ends up in `declinedRenameNames`.
        const initialAttribute = schema?.attributes.find((attribute) => attribute.name === oldName);
        if (initialAttribute?.status === 'NEW') {
          return true;
        }

        // Consent inherits along a chain: a hop joining an accepted chain is
        // accepted, one touching a declined name is declined, neither prompts.
        const consent = resolveAfterEditRenameConsent({
          renames: schema?.renames ?? [],
          declinedRenameNames: schema?.declinedRenameNames ?? [],
          oldName,
          newName,
          mode: renameMigrationModeRef.current,
        });

        if (consent !== 'prompt') {
          return consent === 'accept';
        }

        const key = `${uid}:edit`;
        const acceptedKeys = await requestRenameDecision([
          {
            key,
            uid,
            typeName: schema?.info.displayName ?? uid,
            pairs: [{ oldName, newName }],
            via: [],
          },
        ]);

        if (acceptedKeys === null) {
          return null;
        }

        return acceptedKeys.has(key);
      },
      addCreatedComponentToDynamicZone(payload) {
        dispatch(actions.addCreatedComponentToDynamicZone(payload));
      },
      createSchema(payload) {
        const { folder, ...rest } = payload;
        dispatch(actions.createSchema({ ...rest, folder: toFolderAssignment(folder) }));
      },
      createComponentSchema({ data, uid, componentCategory }) {
        dispatch(actions.createComponentSchema({ data, uid, componentCategory }));
      },
      changeDynamicZoneComponents({ forTarget, targetUid, dynamicZoneTarget, newComponents }) {
        dispatch(
          actions.changeDynamicZoneComponents({
            forTarget,
            targetUid,
            dynamicZoneTarget,
            newComponents,
          })
        );
      },
      removeAttribute(payload) {
        if (payload.forTarget === 'contentType') {
          // Note: willDeleteFieldOfContentType doesn't accept properties
          trackUsage('willDeleteFieldOfContentType');
        }

        dispatch(actions.removeField(payload));
      },
      removeComponentFromDynamicZone(payload) {
        dispatch(actions.removeComponentFromDynamicZone(payload));
      },
      deleteComponent(uid: Internal.UID.Component) {
        const userConfirm = window.confirm(
          formatMessage({
            id: getTrad(`popUpWarning.bodyMessage.component.delete`),
          })
        );

        if (userConfirm) {
          onCloseModal();

          dispatch(actions.deleteComponent(uid));
        }
      },
      deleteContentType(uid: Internal.UID.ContentType) {
        const userConfirm = window.confirm(
          formatMessage({
            id: getTrad(`popUpWarning.bodyMessage.contentType.delete`),
          })
        );

        if (userConfirm) {
          onCloseModal();

          dispatch(actions.deleteContentType(uid));
        }
      },

      createFolder({ section, name, parentId }) {
        dispatch(actions.createFolder({ section, name, parentId, id: generateGroupId() }));
      },
      renameFolder(payload) {
        dispatch(actions.renameFolder(payload));
      },
      moveFolder(payload) {
        dispatch(actions.moveFolder(payload));
      },
      deleteFolderOnly(payload) {
        dispatch(actions.deleteFolderOnly(payload));
      },
      deleteFolderAndContent({ section, id, contentTypeUids }) {
        dispatch(actions.deleteFolderAndContent({ section, id, contentTypeUids }));
      },
      assignContentTypeToFolder(payload) {
        dispatch(actions.assignContentTypeToFolder(payload));
      },
      reorderFolderChildren(payload) {
        dispatch(actions.reorderFolderChildren(payload));
      },

      updateComponentSchema({ data, componentUID }) {
        dispatch(
          actions.updateComponentSchema({
            data,
            uid: componentUID,
          })
        );
      },

      updateComponentUid({ componentUID, newComponentUID }) {
        dispatch(
          actions.updateComponentUid({
            uid: componentUID,
            newComponentUID,
          })
        );
      },

      updateSchema(args) {
        const { folder, ...rest } = args;
        dispatch(actions.updateSchema({ ...rest, folder: toFolderAssignment(folder) }));
      },

      moveAttribute(args) {
        dispatch(actions.moveAttribute(args));
      },

      async applyChange({ action, schema }) {
        const renames = schema.renames ?? [];

        if (action !== 'update' || renames.length === 0) {
          dispatch(actions.applyChange({ action, schema }));
          return true;
        }

        const mode = renameMigrationModeRef.current;

        if (mode === 'never') {
          dispatch(
            actions.applyChange({
              action,
              schema: omit(schema, ['renames']) as ContentType | Component,
            })
          );
          return true;
        }

        // 'always' | 'prompt-before-save': the before-save modal decides per chain.
        if (mode !== 'prompt-after-edit') {
          dispatch(actions.applyChange({ action, schema }));
          return true;
        }

        // 'prompt-after-edit': decide per chain now, inheriting consent already
        // given (or refused) for the hops recorded on the type.
        const existing =
          schema.modelType === 'contentType'
            ? contentTypes[schema.uid as Internal.UID.ContentType]
            : components[schema.uid as Internal.UID.Component];
        const chains = groupRenameChains(schema.uid, renames);
        const { keep, prompt } = splitChainsByInheritedConsent({
          recorded: existing?.renames ?? [],
          declinedRenameNames: existing?.declinedRenameNames ?? [],
          chains,
          renames,
        });

        const accepted = new Set(keep.map((chain) => chain.id));
        if (prompt.length > 0) {
          const typeName = schema.info?.displayName ?? schema.uid;
          const decision = await requestRenameDecision(
            prompt.map((chain) => toPendingRename(chain, renames, { uid: schema.uid, typeName }))
          );

          // The user cancelled: apply nothing.
          if (decision === null) {
            return false;
          }

          decision.forEach((id) => accepted.add(id));
        }

        const declinedChains = chains.filter((chain) => !accepted.has(chain.id));
        const keptRenames = filterRenamesByAcceptedChains(schema.uid, renames, accepted);
        const declinedRenameNames = uniq([
          ...(schema.declinedRenameNames ?? []),
          ...namesOfChains(declinedChains, renames),
        ]);

        dispatch(
          actions.applyChange({
            action,
            schema: {
              ...omit(schema, ['renames', 'declinedRenameNames']),
              ...(keptRenames.length > 0 ? { renames: keptRenames } : {}),
              ...(declinedRenameNames.length > 0 ? { declinedRenameNames } : {}),
            } as ContentType | Component,
          })
        );
        return true;
      },

      history: {
        undo() {
          dispatch(actions.undo());
        },

        redo() {
          dispatch(actions.redo());
        },

        discardAllChanges() {
          dispatch(actions.discardAll());
        },

        canUndo: state.past.length > 0,
        canRedo: state.future.length > 0,
        canDiscardAll: isModified,
      },
    }),
    [
      allComponentsCategories,
      components,
      componentsGroupedByCategory,
      componentsThatHaveOtherComponentInTheirAttributes,
      contentStructure,
      contentTypes,
      dispatch,
      formatMessage,
      initialComponents,
      initialContentTypes,
      isInDevelopmentMode,
      isLoading,
      isModified,
      isSaving,
      nestedComponents,
      onCloseModal,
      requestRenameDecision,
      reservedNames,
      saveSchema,
      sortedContentTypesList,
      state,
      strictRelations,
      trackUsage,
    ]
  );

  return (
    <DataManagerContext.Provider value={context}>
      {children}
      {renameModal && (
        <RenameMigrationModal
          renames={renameModal.renames}
          onConfirm={(acceptedKeys) => renameModal.resolve(acceptedKeys)}
          onCancel={() => renameModal.resolve(null)}
        />
      )}
    </DataManagerContext.Provider>
  );
};

// eslint-disable-next-line import/no-default-export
export default DataManagerProvider;
