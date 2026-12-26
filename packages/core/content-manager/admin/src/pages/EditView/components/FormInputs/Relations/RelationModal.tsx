import * as React from 'react';

import {
  ConfirmDialog,
  DescriptionComponentRenderer,
  Form as FormContext,
  useRBAC,
  useStrapiApp,
  createContext,
  useForm,
  useQueryParams,
  type StrapiAppContextValue,
} from '@strapi/admin/strapi-admin';
import {
  Box,
  Dialog,
  EmptyStateLayout,
  Flex,
  IconButton,
  Loader,
  Modal,
  Typography,
  TextButton,
} from '@strapi/design-system';
import { ArrowLeft, ArrowsOut, WarningCircle } from '@strapi/icons';
import { generateNKeysBetween } from 'fractional-indexing';
import { stringify } from 'qs';
import { useIntl } from 'react-intl';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { styled } from 'styled-components';

import { COLLECTION_TYPES, SINGLE_TYPES } from '../../../../../constants/collections';
import { PERMISSIONS } from '../../../../../constants/plugin';
import { DocumentRBAC, useDocumentRBAC } from '../../../../../features/DocumentRBAC';
import { I18nSharedFieldsLock } from '../../../../../features/I18nSharedFieldsLock';
import { useDoc, useDocument, type UseDocument } from '../../../../../hooks/useDocument';
import { type DocumentMeta } from '../../../../../hooks/useDocumentContext';
import { useDocumentLayout } from '../../../../../hooks/useDocumentLayout';
import { useLazyGetDocumentQuery } from '../../../../../services/documents';
import { buildValidParams } from '../../../../../utils/api';
import { openLinkInNewTab } from '../../../../../utils/newTab';
import { isObject, setIn } from '../../../../../utils/objects';
import { createYupSchema } from '../../../../../utils/validation';
import { DocumentActionButton } from '../../../components/DocumentActions';
import { handleInvisibleAttributes } from '../../../utils/data';
import { DocumentStatus } from '../../DocumentStatus';
import { FormLayout, type FormLayoutProps } from '../../FormLayout';
import { ComponentProvider } from '../ComponentContext';

import type { RelationOpenMode } from '../../../../../../../shared/contracts/content-types';
import type { ContentManagerPlugin, DocumentActionProps } from '../../../../../content-manager';
import type { AnyData } from '../../../utils/data';

export function getCollectionType(url: string) {
  const regex = new RegExp(`(${COLLECTION_TYPES}|${SINGLE_TYPES})`);
  const match = url.match(regex);
  return match ? match[1] : undefined;
}

interface CreateRelationModalValidatorArgs {
  schema: ReturnType<UseDocument>['schema'];
  components: ReturnType<UseDocument>['components'];
  status: NonNullable<ReturnType<UseDocument>['document']>['status'] | undefined;
  initialValues: Record<string, unknown> | undefined;
}

/**
 * Builds the validator for the relation modal form. It mirrors the edit view:
 * fields hidden by their visibility conditions are removed before validation,
 * because the yup schema doesn't know about conditions and would otherwise
 * reject a hidden required field on publish.
 */
export const createRelationModalValidator =
  ({ schema, components, status, initialValues }: CreateRelationModalValidatorArgs) =>
  (values: Record<string, unknown>, options: Record<string, string>) => {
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
  };

const StyledModalContent = styled(Modal.Content)`
  width: 90%;
  max-width: 100%;
  height: 90%;
  max-height: 100%;
`;

type PluginsQuery = Record<string, unknown> | undefined;

/**
 * The query of an edit view opened from a relation: the plugin params of the current page, so a
 * plugin's own params follow the related document, with that document's own locale for i18n.
 */
const getRelationQueryString = (currentDocumentMeta: DocumentMeta, plugins: PluginsQuery) => {
  const locale = currentDocumentMeta.params?.locale;
  // Keys are plugin and param names, so only values need encoding
  const query = stringify(
    { plugins: { ...(isObject(plugins) ? plugins : {}), i18n: locale ? { locale } : undefined } },
    { encodeValuesOnly: true }
  );

  return query ? `?${query}` : '';
};

const getFullPageUrl = (currentDocumentMeta: DocumentMeta, plugins: PluginsQuery): string => {
  const isSingleType = currentDocumentMeta.collectionType === SINGLE_TYPES;
  const queryParams = getRelationQueryString(currentDocumentMeta, plugins);

  return `/content-manager/${currentDocumentMeta.collectionType}/${currentDocumentMeta.model}${isSingleType ? '' : '/' + currentDocumentMeta.documentId}${queryParams}`;
};

/* -------------------------------------------------------------------------------------------------
 * RelationModalRenderer
 * -----------------------------------------------------------------------------------------------*/

/**
 * A local "connect" edit waiting to be applied to a document that isn't the modal's current one.
 * Needed because every level of a nested relation-on-the-fly chain (root document aside) shares
 * one Form instance whose values get wholesale-replaced by fresh initialValues on every
 * `documentHistory` navigation — writing the field directly while a different level is current
 * would land on the wrong document and then immediately be discarded. Instead the patch is stashed
 * here, keyed by the target document, and merged back into that document's initialValues once it
 * becomes current again (see `RelationModal`'s `initialValues` below).
 */
interface PendingConnectPatch {
  fieldToConnect: string;
  relationValue: AnyData;
  componentUIDPath?: string;
  componentUID?: string;
}

const getDocumentHistoryKey = (meta: Pick<DocumentMeta, 'model' | 'documentId'>) =>
  `${meta.model}::${meta.documentId}`;

const EMPTY_PENDING_CONNECTS: PendingConnectPatch[] = [];

interface State {
  documentHistory: DocumentMeta[];
  confirmDialogIntent:
    | null // No dialog
    | 'close' // Close the modal
    | 'back' // Go back one document in the modal's history
    | 'navigate' // Open the document in the edit view instead of in the modal
    | DocumentMeta; // Open a specific document in the modal
  isModalOpen: boolean;
  hasUnsavedChanges: boolean;
  fieldToConnect?: string;
  fieldToConnectUID?: string;
  getParentFormValues?: () => AnyData;
  // Sets a field directly on the parent's own (live, unsaved) form state, so connecting a
  // newly-created relation doesn't require persisting the whole parent document to the server.
  setParentFormValue?: (path: string, value: unknown) => void;
  pendingConnects: Record<string, PendingConnectPatch[]>;
}

type Action =
  | {
      type: 'GO_TO_RELATION';
      payload: {
        document: DocumentMeta;
        shouldBypassConfirmation: boolean;
        fieldToConnect?: string;
        fieldToConnectUID?: string;
        getParentFormValues?: () => AnyData;
        setParentFormValue?: (path: string, value: unknown) => void;
      };
    }
  | {
      type: 'GO_BACK';
      payload: { shouldBypassConfirmation: boolean };
    }
  | {
      type: 'GO_FULL_PAGE';
    }
  | {
      type: 'GO_TO_CREATED_RELATION';
      payload: {
        document: DocumentMeta;
        shouldBypassConfirmation: boolean;
        // Present when the document being connected belongs to a NESTED parent (one still further
        // up `documentHistory`, not the root document) — see `pendingConnects` on `State`.
        connectPatch?: PendingConnectPatch;
      };
    }
  | {
      type: 'CANCEL_CONFIRM_DIALOG';
    }
  | {
      type: 'CLOSE_MODAL';
      payload: { shouldBypassConfirmation: boolean };
    }
  | {
      type: 'SET_HAS_UNSAVED_CHANGES';
      payload: { hasUnsavedChanges: boolean };
    }
  | {
      type: 'CLEAR_PENDING_CONNECTS';
      payload: { documentMeta: Pick<DocumentMeta, 'model' | 'documentId'> };
    };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'GO_TO_RELATION':
      if (state.hasUnsavedChanges && !action.payload.shouldBypassConfirmation) {
        return {
          ...state,
          confirmDialogIntent: action.payload.document,
          fieldToConnect: action.payload.fieldToConnect,
          fieldToConnectUID: action.payload.fieldToConnectUID,
          getParentFormValues: action.payload.getParentFormValues,
          setParentFormValue: action.payload.setParentFormValue,
        };
      }

      const lastItemDocumentHistory = state.documentHistory.at(-1);
      const hasToResetDocumentHistory =
        lastItemDocumentHistory && !lastItemDocumentHistory.documentId;
      return {
        ...state,
        // Reset document history if the last item has documentId undefined
        documentHistory: hasToResetDocumentHistory
          ? [action.payload.document]
          : [...state.documentHistory, action.payload.document],
        confirmDialogIntent: null,
        isModalOpen: true,
        fieldToConnect: hasToResetDocumentHistory ? undefined : action.payload.fieldToConnect,
        fieldToConnectUID: hasToResetDocumentHistory ? undefined : action.payload.fieldToConnectUID,
        getParentFormValues: hasToResetDocumentHistory
          ? undefined
          : action.payload.getParentFormValues,
        setParentFormValue: hasToResetDocumentHistory
          ? undefined
          : action.payload.setParentFormValue,
      };
    case 'GO_BACK':
      if (state.hasUnsavedChanges && !action.payload.shouldBypassConfirmation) {
        return { ...state, confirmDialogIntent: 'back' };
      }

      return {
        ...state,
        documentHistory: state.documentHistory.slice(0, -1),
        confirmDialogIntent: null,
      };
    case 'GO_FULL_PAGE':
      if (state.hasUnsavedChanges) {
        return { ...state, confirmDialogIntent: 'navigate' };
      }

      return {
        ...state,
        documentHistory: [],
        hasUnsavedChanges: false,
        isModalOpen: false,
        confirmDialogIntent: null,
        pendingConnects: {},
      };
    case 'GO_TO_CREATED_RELATION': {
      // Anything beyond the second-to-last history entry is a nested parent still open further up
      // the stack — the root document (outside documentHistory entirely) is handled directly via
      // setParentFormValue instead, since its Form never gets replaced by modal navigation.
      const nestedParentMeta =
        state.documentHistory.length >= 2 ? state.documentHistory.at(-2) : undefined;
      const pendingConnects =
        nestedParentMeta && action.payload.connectPatch
          ? {
              ...state.pendingConnects,
              [getDocumentHistoryKey(nestedParentMeta)]: [
                ...(state.pendingConnects[getDocumentHistoryKey(nestedParentMeta)] ?? []),
                action.payload.connectPatch,
              ],
            }
          : state.pendingConnects;

      return {
        ...state,
        // Reset document history if the last item has documentId undefined
        documentHistory: state.documentHistory
          ? [...state.documentHistory.slice(0, -1), action.payload.document]
          : [action.payload.document],
        confirmDialogIntent: null,
        isModalOpen: true,
        fieldToConnect: undefined,
        fieldToConnectUID: undefined,
        getParentFormValues: undefined,
        setParentFormValue: undefined,
        pendingConnects,
      };
    }
    case 'CANCEL_CONFIRM_DIALOG':
      return {
        ...state,
        confirmDialogIntent: null,
      };
    case 'CLOSE_MODAL':
      if (state.hasUnsavedChanges && !action.payload.shouldBypassConfirmation) {
        return { ...state, confirmDialogIntent: 'close' };
      }

      return {
        ...state,
        documentHistory: [],
        confirmDialogIntent: null,
        hasUnsavedChanges: false,
        isModalOpen: false,
        fieldToConnect: undefined,
        fieldToConnectUID: undefined,
        getParentFormValues: undefined,
        setParentFormValue: undefined,
        pendingConnects: {},
      };
    case 'SET_HAS_UNSAVED_CHANGES':
      return {
        ...state,
        hasUnsavedChanges: action.payload.hasUnsavedChanges,
      };
    case 'CLEAR_PENDING_CONNECTS': {
      const key = getDocumentHistoryKey(action.payload.documentMeta);

      if (!(key in state.pendingConnects)) {
        return state;
      }

      const pendingConnects = { ...state.pendingConnects };
      delete pendingConnects[key];

      return { ...state, pendingConnects };
    }
    default:
      return state;
  }
}

/**
 * Whether any relation-on-the-fly modal is currently open, anywhere on the page.
 *
 * The modal's React context (`RelationModalProvider`, below) only reaches the modal's own subtree
 * (the relation field that renders it), so components mounted outside that subtree — like the
 * background entry's save/publish buttons in the side panel — can't read `state.isModalOpen` from
 * context. This module-level counter is the cross-tree signal those components use instead, so
 * they can tell a relation modal is open and suppress their own keyboard shortcuts while it is.
 */
let openRelationModalCount = 0;

const isAnyRelationModalOpen = () => openRelationModalCount > 0;

interface RelationModalContextValue {
  state: State;
  dispatch: React.Dispatch<Action>;
  rootDocumentMeta: DocumentMeta;
  currentDocumentMeta: DocumentMeta;
  currentDocument: ReturnType<UseDocument>;
  onPreview?: () => void;
  isCreating: boolean;
  relationOpenMode: RelationOpenMode;
}

const [RelationModalProvider, useRelationModal] =
  createContext<RelationModalContextValue>('RelationModal');

function isRenderProp(
  children: RelationModalRendererProps['children']
): children is (props: {
  dispatch: (action: Action) => void;
  relationOpenMode: RelationOpenMode;
}) => React.ReactNode {
  return typeof children === 'function';
}

type RelationModalRendererProps =
  // Is editing
  | {
      relation: DocumentMeta;
      children: React.ReactNode;
    }
  // Is creating
  | {
      relation?: never;
      children: (props: {
        dispatch: (action: Action) => void;
        relationOpenMode: RelationOpenMode;
      }) => React.ReactNode;
    };

const RootRelationRenderer = (props: RelationModalRendererProps) => {
  const { children } = props;

  const [state, dispatch] = React.useReducer(reducer, {
    documentHistory: [],
    confirmDialogIntent: null,
    isModalOpen: false,
    hasUnsavedChanges: false,
    fieldToConnect: undefined,
    pendingConnects: {},
  });

  const rootDocument = useDoc();
  const [{ query }] = useQueryParams();
  const params = React.useMemo(() => buildValidParams(query ?? {}), [query]);

  const rootDocumentMeta: DocumentMeta = {
    documentId: rootDocument.document?.documentId || '',
    model: rootDocument.model,
    collectionType: rootDocument.collectionType,
    params,
  };

  // Get the relationOpenMode setting from the current document's layout configuration
  const documentLayoutResponse = useDocumentLayout(rootDocument.model);
  const relationOpenMode: RelationOpenMode =
    documentLayoutResponse.edit?.settings?.relationOpenMode ?? 'modal';

  const currentDocumentMeta = state.documentHistory.at(-1) ?? rootDocumentMeta;
  const currentDocument = useDocument(currentDocumentMeta);
  // TODO: check if we can remove the single type check
  const isSingleType = currentDocumentMeta.collectionType === SINGLE_TYPES;
  const isCreating = !currentDocumentMeta.documentId && !isSingleType;

  const { isModalOpen } = state;
  React.useEffect(() => {
    if (!isModalOpen) {
      return;
    }

    openRelationModalCount += 1;

    return () => {
      openRelationModalCount -= 1;
    };
  }, [isModalOpen]);

  /**
   * There is no parent relation, so the relation modal doesn't exist. Create it and set up all the
   * pieces that will be used by potential child relations: the context, header, form, and footer.
   */
  return (
    <RelationModalProvider
      state={state}
      dispatch={dispatch}
      rootDocumentMeta={rootDocumentMeta}
      currentDocumentMeta={currentDocumentMeta}
      currentDocument={currentDocument}
      isCreating={isCreating}
      relationOpenMode={relationOpenMode}
    >
      <RelationModal>
        {isRenderProp(children)
          ? children({ dispatch, relationOpenMode })
          : props.relation && (
              <RelationModalTrigger relation={props.relation}>{children}</RelationModalTrigger>
            )}
      </RelationModal>
    </RelationModalProvider>
  );
};

const NestedRelationRenderer = (props: RelationModalRendererProps) => {
  const { children } = props;
  const dispatch = useRelationModal('NestedRelation', (state) => state.dispatch);
  const relationOpenMode = useRelationModal('NestedRelation', (state) => state.relationOpenMode);

  return isRenderProp(children)
    ? children({ dispatch, relationOpenMode })
    : props.relation && (
        <RelationModalTrigger relation={props.relation}>{children}</RelationModalTrigger>
      ); /* This is the trigger that will be rendered in the parent relation */
};

/**
 * Component responsible for rendering its children wrapped in a modal, form and context if needed
 */
const RelationModalRenderer = (props: RelationModalRendererProps) => {
  // We're in a nested relation if the relation modal context is not undefined
  const isNested = useRelationModal('RelationContextWrapper', (state) => state != undefined, false);

  return isNested ? <NestedRelationRenderer {...props} /> : <RootRelationRenderer {...props} />;
};

/* -------------------------------------------------------------------------------------------------
 * RelationModal
 * -----------------------------------------------------------------------------------------------*/
/**
 * Whether two metas point to the same document, locale and status. Compared by identity, not by
 * URL: the page URL and a rebuilt one can differ in param order and encoding. No status means the
 * draft, as the API serves it: the page's Published tab is not the draft the modal shows.
 */
const isSameDocument = (a: DocumentMeta, b: DocumentMeta) =>
  a.model === b.model &&
  a.documentId === b.documentId &&
  (a.params?.locale ?? null) === (b.params?.locale ?? null) &&
  (a.params?.status ?? 'draft') === (b.params?.status ?? 'draft');

const generateCreateUrl = (currentDocumentMeta: DocumentMeta, plugins: PluginsQuery) => {
  return `/content-manager/${currentDocumentMeta.collectionType}/${currentDocumentMeta.model}/create${getRelationQueryString(currentDocumentMeta, plugins)}`;
};

/**
 * Where "Go to entry" leads from the modal: the edit view of the document, or null when the page
 * already shows it, where closing the modal is enough.
 */
const getGoToEntryUrl = ({
  currentDocumentMeta,
  rootDocumentMeta,
  isCreating,
  plugins,
}: {
  currentDocumentMeta: DocumentMeta;
  rootDocumentMeta: DocumentMeta;
  isCreating: boolean;
  plugins: PluginsQuery;
}) => {
  if (isCreating) {
    return generateCreateUrl(currentDocumentMeta, plugins);
  }

  if (isSameDocument(currentDocumentMeta, rootDocumentMeta)) {
    return null;
  }

  return getFullPageUrl(currentDocumentMeta, plugins);
};

/**
 * Pre-fill the inverse relation with the parent that opened create-on-the-fly.
 * One-way relations have no inverse; unsaved parents have no documentId.
 */
const prefillParentRelation = ({
  initialValues,
  fieldToConnect,
  childSchema,
  parentDocument,
  parentModel,
}: {
  initialValues?: AnyData;
  fieldToConnect?: string;
  childSchema?: { attributes?: Record<string, unknown> };
  parentDocument?: Record<string, unknown>;
  parentModel?: string;
}): AnyData | undefined => {
  const documentId = parentDocument?.documentId;
  // mappedBy/inversedBy names a top-level attribute, not a component path.
  const parentFieldName = fieldToConnect;

  if (!initialValues || typeof documentId !== 'string' || !documentId || !parentFieldName) {
    return initialValues;
  }

  const inverseField = Object.entries(childSchema?.attributes ?? {}).find(([, attribute]) => {
    const relation = attribute as {
      type?: string;
      target?: string;
      inversedBy?: string;
      mappedBy?: string;
    };

    return (
      relation.type === 'relation' &&
      relation.target === parentModel &&
      (relation.inversedBy === parentFieldName || relation.mappedBy === parentFieldName)
    );
  })?.[0];

  if (!inverseField) {
    return initialValues;
  }

  const id = parentDocument.id ?? documentId;

  return {
    ...initialValues,
    [inverseField]: {
      connect: [
        {
          ...Object.fromEntries(
            Object.entries(parentDocument).filter(
              ([, value]) =>
                value === null || ['string', 'number', 'boolean'].includes(typeof value)
            )
          ),
          id,
          documentId,
          apiData: {
            id,
            documentId,
            locale: parentDocument.locale,
            isTemporary: true,
          },
          __temp_key__: generateNKeysBetween(null, null, 1)[0],
        },
      ],
      disconnect: [],
    },
  };
};

const RelationModal = ({ children }: { children: React.ReactNode }) => {
  const { formatMessage } = useIntl();
  const navigate = useNavigate();
  const [{ query }] = useQueryParams<{ plugins?: Record<string, unknown> }>();
  const state = useRelationModal('RelationModalForm', (state) => state.state);
  const dispatch = useRelationModal('RelationModalForm', (state) => state.dispatch);
  const currentDocumentMeta = useRelationModal(
    'RelationModalForm',
    (state) => state.currentDocumentMeta
  );
  const currentDocument = useRelationModal('RelationModalForm', (state) => state.currentDocument);
  const isCreating = useRelationModal('RelationModalForm', (state) => state.isCreating);
  const rootDocumentMeta = useRelationModal('RelationModalForm', (state) => state.rootDocumentMeta);
  const parentDocumentMeta = state.documentHistory.at(-2) ?? rootDocumentMeta;
  const parentDocument = useDocument(parentDocumentMeta, {
    skip: !isCreating || !state.fieldToConnect,
  });

  const pendingConnectsForCurrent =
    useRelationModal(
      'RelationModalForm',
      (state) => state.state.pendingConnects[getDocumentHistoryKey(currentDocumentMeta)],
      false
    ) ?? EMPTY_PENDING_CONNECTS;

  // Re-apply any local "connect" edits recorded for this document while a nested child was open,
  // since navigating here just replaced the Form's values with a fresh, patch-less snapshot.
  const initialValues = React.useMemo(() => {
    const baseInitialValues = prefillParentRelation({
      initialValues: currentDocument.getInitialFormValues(isCreating),
      fieldToConnect: isCreating ? state.fieldToConnect : undefined,
      childSchema: currentDocument.schema,
      parentDocument: parentDocument.document,
      parentModel: parentDocumentMeta.model,
    });

    // The document (and its default values) may still be loading, e.g. right after navigating
    // back to a document that now has a real documentId. Let the loading guard below handle it
    // instead of trying to patch a value that doesn't exist yet.
    if (!baseInitialValues) {
      return baseInitialValues;
    }

    return pendingConnectsForCurrent.reduce((values, patch) => {
      const withRelation = setIn(values, patch.fieldToConnect, patch.relationValue);

      return patch.componentUIDPath && patch.componentUID !== undefined
        ? setIn(withRelation, patch.componentUIDPath, patch.componentUID)
        : withRelation;
    }, baseInitialValues);
  }, [
    currentDocument,
    isCreating,
    state.fieldToConnect,
    parentDocument.document,
    parentDocumentMeta.model,
    pendingConnectsForCurrent,
  ]);

  /*
   * We must wrap the modal window with Component Provider with reset values
   * to avoid inheriting id and uid from the root document and having weird
   * behaviors with simple relationships..
   */
  return (
    <ComponentProvider id={undefined} level={-1} uid={undefined} type={undefined}>
      <Modal.Root
        open={state.isModalOpen}
        onOpenChange={(open) => {
          if (!open) {
            dispatch({
              type: 'CLOSE_MODAL',
              payload: { shouldBypassConfirmation: false },
            });
          }
        }}
      >
        {children}
        <StyledModalContent>
          <Modal.Header gap={2}>
            <Flex justifyContent="space-between" alignItems="center" width="100%">
              <Flex gap={2}>
                <IconButton
                  withTooltip={false}
                  label={formatMessage({ id: 'global.back', defaultMessage: 'Back' })}
                  variant="ghost"
                  disabled={state.documentHistory.length < 2}
                  onClick={() => {
                    dispatch({
                      type: 'GO_BACK',
                      payload: { shouldBypassConfirmation: false },
                    });
                  }}
                  marginRight={1}
                >
                  <ArrowLeft />
                </IconButton>
                <Modal.Title fontWeight={600}>
                  {isCreating
                    ? formatMessage({
                        id: 'content-manager.relation.create',
                        defaultMessage: 'Create a relation',
                      })
                    : formatMessage({
                        id: 'content-manager.components.RelationInputModal.modal-title',
                        defaultMessage: 'Edit a relation',
                      })}
                </Modal.Title>
              </Flex>
              <IconButton
                onClick={() => {
                  const goToEntryUrl = getGoToEntryUrl({
                    currentDocumentMeta,
                    rootDocumentMeta,
                    isCreating,
                    plugins: query.plugins,
                  });

                  if (goToEntryUrl === null) {
                    // The page already shows this document: close the modal as its close button does
                    dispatch({ type: 'CLOSE_MODAL', payload: { shouldBypassConfirmation: false } });
                    return;
                  }

                  dispatch({
                    type: 'GO_FULL_PAGE',
                  });
                  if (!state.hasUnsavedChanges) {
                    navigate(goToEntryUrl);
                  }
                }}
                variant="tertiary"
                label={formatMessage({
                  id: 'content-manager.components.RelationInputModal.button-fullpage',
                  defaultMessage: 'Go to entry',
                })}
              >
                <ArrowsOut />
              </IconButton>
            </Flex>
          </Modal.Header>
          <Modal.Body>
            <FormContext
              /**
               * `Form` applies new `initialValues` in an effect, so for one render after the
               * current document changes (closing the modal or going back) it still holds the
               * previous document's values while the new document's layout is rendered. Fields
               * with different types under the same name (e.g. a Blocks field on the root entry
               * and a string field on the relation) then crash in their input. Remounting the
               * form per document keeps values and layout in sync.
               */
              key={[
                currentDocumentMeta.model,
                currentDocumentMeta.documentId ?? 'create',
                currentDocumentMeta.params?.locale ?? '',
              ].join(':')}
              method={isCreating ? 'POST' : 'PUT'}
              initialValues={initialValues}
              validate={createRelationModalValidator({
                schema: currentDocument.schema,
                components: currentDocument.components,
                status: currentDocument.document?.status,
                initialValues,
              })}
            >
              <RelationModalBody />
            </FormContext>
          </Modal.Body>
        </StyledModalContent>
      </Modal.Root>
    </ComponentProvider>
  );
};
/**
 * All the main content (not header and footer) of the relation modal, plus the confirmation dialog.
 * Will be wrapped in a Modal.Body by the RelationModal component.
 * Cannot be moved directly inside RelationModal because it needs access to the context via hooks.
 */
const RelationModalBody = () => {
  const navigate = useNavigate();
  const [{ query }] = useQueryParams<{ plugins?: Record<string, unknown> }>();
  const { formatMessage } = useIntl();

  const [triggerRefetchDocument] = useLazyGetDocumentQuery();

  const state = useRelationModal('RelationModalForm', (state) => state.state);
  const dispatch = useRelationModal('RelationModalForm', (state) => state.dispatch);
  const rootDocumentMeta = useRelationModal('RelationModalForm', (state) => state.rootDocumentMeta);
  const currentDocumentMeta = useRelationModal(
    'RelationModalForm',
    (state) => state.currentDocumentMeta
  );
  const isCreating = useRelationModal('RelationModalForm', (state) => state.isCreating);

  /**
   * One-way sync the modified state from the form to the modal state.
   * It is needed because we need to consume state from the form context in order to lift it up
   * into the modal context. It is not possible otherwise because the modal needs the form state,
   * but it must be a parent of the form.
   */
  const modified = useForm('FormWatcher', (state) => state.modified);
  const isSubmitting = useForm('FormWatcher', (state) => state.isSubmitting);
  const hasUnsavedChanges = modified && !isSubmitting;
  React.useEffect(() => {
    dispatch({ type: 'SET_HAS_UNSAVED_CHANGES', payload: { hasUnsavedChanges } });
  }, [hasUnsavedChanges, dispatch]);

  const handleCloseModal = (shouldBypassConfirmation: boolean) => {
    dispatch({ type: 'CLOSE_MODAL', payload: { shouldBypassConfirmation } });

    if (shouldBypassConfirmation || !state.hasUnsavedChanges) {
      // TODO: check if we can avoid this by relying on RTK invalidatesTags.
      // If so we can delete this function and dispatch the events directly
      triggerRefetchDocument(
        // TODO check if params should be removed (as they were before)
        rootDocumentMeta,
        // Favor the cache
        true
      );
    }
  };

  const handleRedirection = () => {
    const goToEntryUrl = getGoToEntryUrl({
      currentDocumentMeta,
      rootDocumentMeta,
      isCreating,
      plugins: query.plugins,
    });

    if (goToEntryUrl === null) {
      handleCloseModal(true);
    } else {
      navigate(goToEntryUrl);
    }
  };

  const handleConfirm = () => {
    if (state.confirmDialogIntent === null) {
      return;
    }
    if (state.confirmDialogIntent === 'navigate') {
      handleRedirection();
    } else if (state.confirmDialogIntent === 'back') {
      dispatch({ type: 'GO_BACK', payload: { shouldBypassConfirmation: true } });
    } else if (state.confirmDialogIntent === 'close') {
      handleCloseModal(true);
    } else if ('documentId' in state.confirmDialogIntent) {
      dispatch({
        type: 'GO_TO_RELATION',
        payload: {
          document: state.confirmDialogIntent,
          shouldBypassConfirmation: true,
          fieldToConnect: state.fieldToConnect,
          fieldToConnectUID: state.fieldToConnectUID,
          getParentFormValues: state.getParentFormValues,
          setParentFormValue: state.setParentFormValue,
        },
      });
    }
  };

  return (
    <>
      <RelationModalForm />
      <Dialog.Root open={state.confirmDialogIntent != null}>
        <ConfirmDialog
          onConfirm={() => handleConfirm()}
          onCancel={() => dispatch({ type: 'CANCEL_CONFIRM_DIALOG' })}
          variant="danger"
        >
          {formatMessage({
            id: 'content-manager.components.RelationInputModal.confirmation-message',
            defaultMessage:
              'Some changes were not saved. Are you sure you want to close this relation? All changes that were not saved will be lost.',
          })}
        </ConfirmDialog>
      </Dialog.Root>
    </>
  );
};

const RelationModalTrigger = ({
  children,
  relation,
}: {
  children: React.ReactNode;
  relation: DocumentMeta;
}) => {
  const dispatch = useRelationModal('ModalTrigger', (state) => state.dispatch);
  const relationOpenMode = useRelationModal('ModalTrigger', (state) => state.relationOpenMode);

  const [{ query }] = useQueryParams<{ plugins?: Record<string, unknown> }>();
  const fullPageUrl = getFullPageUrl(relation, query.plugins);

  if (relationOpenMode === 'newTab') {
    return (
      <StyledRelationLink
        to={fullPageUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={openLinkInNewTab}
      >
        {children}
      </StyledRelationLink>
    );
  }

  if (relationOpenMode === 'page') {
    return <StyledRelationLink to={fullPageUrl}>{children}</StyledRelationLink>;
  }

  return (
    <StyledTextButton
      onClick={() =>
        dispatch({
          type: 'GO_TO_RELATION',
          payload: { document: relation, shouldBypassConfirmation: false },
        })
      }
    >
      {children}
    </StyledTextButton>
  );
};

const StyledTextButton = styled(TextButton)`
  max-width: 100%;
  & > span {
    font-size: ${({ theme }) => theme.fontSizes[2]};
    width: inherit;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
`;

const StyledRelationLink = styled(RouterLink)`
  max-width: 100%;
  font-size: ${({ theme }) => theme.fontSizes[2]};
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  display: block;
  color: ${({ theme }) => theme.colors.primary600};
  text-decoration: none;

  &:hover,
  &:focus {
    color: ${({ theme }) => theme.colors.primary700};
    text-decoration: underline;
  }
`;

/**
 * The mini edit view for a relation that is displayed inside a modal.
 * It's complete with its header, document actions and form layout.
 */
const RelationModalForm = () => {
  const { formatMessage } = useIntl();

  const currentDocumentMeta = useRelationModal(
    'RelationModalForm',
    (state) => state.currentDocumentMeta
  );
  const isCreating = useRelationModal('RelationModalForm', (state) => state.isCreating);
  const currentDocument = useRelationModal('RelationModalForm', (state) => state.currentDocument);
  const documentLayoutResponse = useDocumentLayout(currentDocumentMeta.model);
  const plugins = useStrapiApp('RelationModalForm', (state) => state.plugins);

  const initialValues = isCreating
    ? currentDocument.getInitialFormValues(isCreating)
    : currentDocument.getInitialFormValues();

  const {
    permissions = [],
    isLoading: isLoadingPermissions,
    error,
  } = useRBAC(
    PERMISSIONS.map((action) => ({
      action,
      subject: currentDocumentMeta.model,
    }))
  );

  const isLoading =
    isLoadingPermissions || documentLayoutResponse.isLoading || currentDocument.isLoading;

  if (isLoading && !currentDocument.document?.documentId) {
    return (
      <Loader small>
        {formatMessage({
          id: 'content-manager.ListViewTable.relation-loading',
          defaultMessage: 'Relations are loading',
        })}
      </Loader>
    );
  }

  if (
    error ||
    !currentDocumentMeta.model ||
    documentLayoutResponse.error ||
    (!isCreating && !currentDocument.document) ||
    (!isCreating && !currentDocument.meta) ||
    !currentDocument.schema ||
    !initialValues
  ) {
    return (
      <Flex alignItems="center" height="100%" justifyContent="center">
        <EmptyStateLayout
          icon={<WarningCircle width="16rem" />}
          content={formatMessage({
            id: 'anErrorOccurred',
            defaultMessage: 'Whoops! Something went wrong. Please, try again.',
          })}
        />
      </Flex>
    );
  }

  const documentTitle = currentDocument.getTitle(documentLayoutResponse.edit.settings.mainField);
  const hasDraftAndPublished = currentDocument.schema?.options?.draftAndPublish ?? false;

  const props = {
    activeTab: 'draft',
    collectionType: currentDocumentMeta.collectionType,
    model: currentDocumentMeta.model,
    documentId: currentDocumentMeta.documentId,
    document: currentDocument.document,
    meta: currentDocument.meta,
  } satisfies DocumentActionProps;

  return (
    <DocumentRBAC permissions={permissions} model={currentDocumentMeta.model}>
      {/* The edit view's unlock applies to its own entry, never to a related one. */}
      <I18nSharedFieldsLock>
        <RelationModalFormBody
          currentDocument={currentDocument}
          documentTitle={documentTitle}
          hasDraftAndPublished={hasDraftAndPublished}
          layout={documentLayoutResponse.edit.layout}
          plugins={plugins}
          props={props}
        />
      </I18nSharedFieldsLock>
    </DocumentRBAC>
  );
};

interface RelationModalFormBodyProps {
  currentDocument: ReturnType<UseDocument>;
  documentTitle: string;
  hasDraftAndPublished: boolean;
  layout: FormLayoutProps['layout'];
  plugins: StrapiAppContextValue['plugins'];
  props: DocumentActionProps;
}

/**
 * Rendered as the child of `DocumentRBAC` so it can wait on `useDocumentRBAC`'s `isLoading`
 * before showing the document actions and form — otherwise fields briefly render as
 * not-allowed while permissions are still resolving.
 */
const RelationModalFormBody = ({
  currentDocument,
  documentTitle,
  hasDraftAndPublished,
  layout,
  plugins,
  props,
}: RelationModalFormBodyProps) => {
  const { formatMessage } = useIntl();
  const isLoadingActionsRBAC = useDocumentRBAC('RelationModalFormBody', (state) => state.isLoading);

  if (isLoadingActionsRBAC) {
    return (
      <Loader small>
        {formatMessage({
          id: 'content-manager.ListViewTable.relation-loading',
          defaultMessage: 'Relations are loading',
        })}
      </Loader>
    );
  }

  return (
    <>
      <Flex alignItems="flex-start" direction="column" gap={2}>
        <Flex width="100%" justifyContent="space-between" gap={2}>
          <Typography tag="h2" variant="alpha">
            {documentTitle}
          </Typography>
          <Flex gap={2}>
            <DescriptionComponentRenderer
              props={props}
              descriptions={(
                plugins['content-manager'].apis as ContentManagerPlugin['config']['apis']
              ).getDocumentActions('relation-modal')}
            >
              {(actions) => {
                const filteredActions = actions.filter((action) => {
                  return [action.position].flat().includes('relation-modal');
                });
                const [primaryAction, secondaryAction] = filteredActions;

                if (!primaryAction && !secondaryAction) return null;

                // Both actions are available when draft and publish enabled
                if (primaryAction && secondaryAction) {
                  return (
                    <>
                      {/* Save */}
                      <DocumentActionButton
                        {...secondaryAction}
                        variant={secondaryAction.variant || 'secondary'}
                      />
                      {/* Publish */}
                      <DocumentActionButton
                        {...primaryAction}
                        variant={primaryAction.variant || 'default'}
                      />
                    </>
                  );
                }

                // Otherwise we just have the save action
                return (
                  <DocumentActionButton
                    {...primaryAction}
                    variant={primaryAction.variant || 'secondary'}
                  />
                );
              }}
            </DescriptionComponentRenderer>
          </Flex>
        </Flex>
        {hasDraftAndPublished ? (
          <Box>
            <DocumentStatus status={currentDocument.document?.status} />
          </Box>
        ) : null}
      </Flex>

      <Flex flex={1} overflow="auto" alignItems="stretch" paddingTop={7}>
        <Box overflow="auto" flex={1}>
          <FormLayout layout={layout} document={currentDocument} hasBackground={false} />
        </Box>
      </Flex>
    </>
  );
};

export {
  reducer,
  RelationModalRenderer,
  useRelationModal,
  isAnyRelationModalOpen,
  getFullPageUrl,
  generateCreateUrl,
  getGoToEntryUrl,
  isSameDocument,
  prefillParentRelation,
  RelationModalFormBody,
};
export type { State, Action, RelationOpenMode, PendingConnectPatch, RelationModalFormBodyProps };
