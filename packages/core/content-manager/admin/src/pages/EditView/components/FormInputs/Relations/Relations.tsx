import * as React from 'react';

import {
  type InputProps,
  useField,
  useForm,
  useNotification,
  useFocusInputField,
  useQueryParams,
  useRBAC,
  useIsDesktop,
} from '@strapi/admin/strapi-admin';
import {
  Box,
  Combobox,
  ComboboxOption,
  Flex,
  IconButton,
  TextButton,
  Typography,
  VisuallyHidden,
  useComposedRefs,
  Link,
  Field,
  FlexComponent,
  BoxComponent,
  EmptyStateLayout,
} from '@strapi/design-system';
import { Cross, Drag, ArrowClockwise, Link as LinkIcon, Plus, WarningCircle } from '@strapi/icons';
import { generateNKeysBetween } from 'fractional-indexing';
import { getEmptyImage } from 'react-dnd-html5-backend';
import { useIntl } from 'react-intl';
import { FixedSizeList, ListChildComponentProps } from 'react-window';
import { styled } from 'styled-components';

import { RelationDragPreviewProps } from '../../../../../components/DragPreviews/RelationDragPreview';
import { COLLECTION_TYPES } from '../../../../../constants/collections';
import { ItemTypes } from '../../../../../constants/dragAndDrop';
import { PERMISSIONS } from '../../../../../constants/plugin';
import { DocumentRBAC, useDocumentRBAC } from '../../../../../features/DocumentRBAC';
import { useContentTypeSchema } from '../../../../../hooks/useContentTypeSchema';
import { useDebounce } from '../../../../../hooks/useDebounce';
import { useDocument } from '../../../../../hooks/useDocument';
import { type DocumentMeta, useDocumentContext } from '../../../../../hooks/useDocumentContext';
import { type EditFieldLayout } from '../../../../../hooks/useDocumentLayout';
import {
  DROP_SENSITIVITY,
  UseDragAndDropOptions,
  useDragAndDrop,
} from '../../../../../hooks/useDragAndDrop';
import { useHasBeenNearViewport } from '../../../../../hooks/useHasBeenNearViewport';
import {
  useGetRelationsQuery,
  useLazySearchRelationsQuery,
  RelationResult,
} from '../../../../../services/relations';
import { buildValidParams } from '../../../../../utils/api';
import { type MainField } from '../../../../../utils/attributes';
import { setIn } from '../../../../../utils/objects';
import { getRelationLabel } from '../../../../../utils/relations';
import { getTranslation } from '../../../../../utils/translations';
import { DocumentStatus } from '../../DocumentStatus';
import { useComponent } from '../ComponentContext';
import { RelationModalRenderer, getCollectionType } from '../Relations/RelationModal';

import type { FindAvailable } from '../../../../../../../shared/contracts/relations';
import type { Schema } from '@strapi/types';

/**
 * Remove a relation, whether it's been already saved or not.
 * It's used both in RelationsList, where the "remove relation" button is, and in the input,
 * because we sometimes need to remove a previous relation when selecting a new one.
 */
function useHandleDisconnect(fieldName: string, consumerName: string) {
  const field = useField<RelationsFormValue>(fieldName);
  const removeFieldRow = useForm(consumerName, (state) => state.removeFieldRow);
  const addFieldRow = useForm(consumerName, (state) => state.addFieldRow);

  const handleDisconnect = React.useCallback<ListItemProps['data']['handleDisconnect']>(
    (relation) => {
      if (field.value && field.value.connect) {
        /**
         * A relation will exist in the `connect` array _if_ it has
         * been added without saving. In this case, we just remove it
         * from the connect array
         */
        const indexOfRelationInConnectArray = field.value.connect.findIndex(
          (rel: NonNullable<RelationsFormValue['connect']>[number]) => rel.id === relation.id
        );

        if (indexOfRelationInConnectArray >= 0) {
          removeFieldRow(`${fieldName}.connect`, indexOfRelationInConnectArray);
          return;
        }
      }

      addFieldRow(`${fieldName}.disconnect`, {
        id: relation.id,
        status: relation.status,
        apiData: {
          id: relation.id,
          documentId: relation.documentId,
          locale: relation.locale,
        },
      });
    },
    [addFieldRow, field.value, fieldName, removeFieldRow]
  );

  return handleDisconnect;
}

/* -------------------------------------------------------------------------------------------------
 * RelationsField
 * -----------------------------------------------------------------------------------------------*/

const RELATIONS_TO_DISPLAY = 5;
const ONE_WAY_RELATIONS = new Set([
  'oneWay',
  'oneToOne',
  'manyToOne',
  'oneToManyMorph',
  'oneToOneMorph',
]);
const EMPTY_RELATION_RESULTS: RelationResult[] = [];

type RelationPosition =
  | (Pick<RelationResult, 'status' | 'locale'> & {
      before: string;
      start?: never;
      end?: never;
    })
  | { start: boolean; before?: never; end?: never; status?: never; locale?: never }
  | { end: boolean; before?: never; start?: never; status?: never; locale?: never };

interface Relation extends Pick<RelationResult, 'documentId' | 'id' | 'locale' | 'status'> {
  href: string;
  label: string;
  position?: RelationPosition;
  __temp_key__: string;
  apiData?: {
    documentId: RelationResult['documentId'];
    id: RelationResult['id'];
    locale?: RelationResult['locale'];
    position: RelationPosition;
    // Added this property to prevent call useDocument with a not temporary relation (one already saved in the database)
    isTemporary?: boolean;
  };
}

interface RelationsFieldProps
  extends
    Omit<Extract<EditFieldLayout, { type: 'relation' }>, 'size' | 'hint'>,
    Pick<InputProps, 'hint'> {}

export interface RelationsFormValue {
  connect?: Relation[];
  disconnect?: Pick<Relation, 'id' | 'status'>[];
}

/**
 * TODO: we get a rather ugly flash when we remove a single relation from the list leaving
 * no other relations when we press save. The initial relation re-renders, probably because
 * of the lag in the Form cleaning it's "disconnect" array, whilst our data has not been invalidated.
 *
 * Could we invalidate relation data on the document actions? Should we?
 */

/**
 * @internal
 * @description The relations field holds a lot of domain logic for handling relations which is rather complicated
 * At present we do not expose this to plugin developers, however, they are able to overwrite it themselves should
 * they wish to do so.
 */
const RelationsField = React.forwardRef<HTMLDivElement, RelationsFieldProps>(
  ({ disabled, label, ...props }, ref) => {
    const { currentDocument, currentDocumentMeta } = useDocumentContext('RelationsField');

    const [currentPage, setCurrentPage] = React.useState(1);

    // Use the documentId from the actual document, not the params (meta)
    const documentId = currentDocument.document?.documentId;

    const { formatMessage } = useIntl();
    const emptyLabel = formatMessage({
      id: 'content-manager.containers.empty-label',
      defaultMessage: 'Untitled',
    });

    const isMorph = props.attribute.relation.toLowerCase().includes('morph');
    const isDisabled = isMorph || disabled;
    // @ts-expect-error – `targetModel` exists on supported non-morph relations (morph is disabled).
    const targetModel = props.attribute.targetModel;

    const componentId = useComponent('RelationsField', (state) => state.id);
    const componentUID = useComponent('RelationsField', (state) => state.uid);

    const isSubmitting = useForm('RelationsList', (state) => state.isSubmitting);

    React.useEffect(() => {
      setCurrentPage(1);
    }, [isSubmitting]);

    const component = componentUID ? currentDocument.components[componentUID] : undefined;

    /**
     * We'll always have a documentId in a created entry, so we look for a componentId first.
     * Same with `uid` and `documentModel`.
     * The componentId is empty when adding a new component in a repeatable. Let it be null to skip isRelatedToCurrentDocument
     */
    const model = componentUID || currentDocumentMeta.model;
    const id = componentUID ? componentId?.toString() : documentId;

    /**
     * The `name` prop is a complete path to the field, e.g. `field1.field2.field3`.
     * Where the above example would a nested field within two components, however
     * we only require the field on the component not the complete path since we query
     * individual components. Therefore we split the string and take the last item.
     */
    const [targetField] = props.name.split('.').slice(-1);

    const schemaAttributes = component
      ? (component.attributes ?? {})
      : (currentDocument.schema?.attributes ?? {});

    /**
     * Confirm the target field is related to the current document.
     * Since relations can exist in a modal on top of the root document,
     * we need to ensure we are fetching relations for the correct document (root document vs related document),
     */
    const isRelatedToCurrentDocument =
      Object.values(schemaAttributes).filter(
        (attribute) =>
          attribute.type === 'relation' &&
          'target' in attribute &&
          'target' in props.attribute &&
          attribute.target === props.attribute.target
      ).length > 0;

    const fieldRef = React.useRef<HTMLDivElement>(null);
    const composedRefs = useComposedRefs(ref, fieldRef);
    /**
     * A large content type can have hundreds of relation fields. Only fetch the relations of the
     * fields the user can see (or is about to), instead of all of them on load and again after
     * every save.
     */
    const hasBeenNearViewport = useHasBeenNearViewport(fieldRef);

    const shouldLoadSavedRelations = Boolean(id) && isRelatedToCurrentDocument;
    const {
      data: loadedData,
      isLoading,
      isFetching,
      isError,
      refetch,
    } = useGetRelationsQuery(
      {
        model,
        targetField,
        // below we don't run the query if there is no id.
        id,
        params: {
          ...currentDocumentMeta.params,
          pageSize: RELATIONS_TO_DISPLAY,
          page: currentPage,
        },
      },
      {
        refetchOnMountOrArgChange: true,
        skip: !shouldLoadSavedRelations || !hasBeenNearViewport,
      }
    );

    /**
     * A skipped query keeps returning the data of the last query that ran. When a saved component
     * is replaced in place by one without an id (e.g. a copy of another component), that data is
     * the relations of the replaced component: nothing is loaded for a component without an id.
     */
    const data = shouldLoadSavedRelations ? loadedData : undefined;

    /**
     * Choosing a new entry for a single relation replaces the saved one, which `handleConnect`
     * can only disconnect once it is loaded. Until then, the combobox stays disabled.
     */
    const isWaitingForSavedRelation =
      ONE_WAY_RELATIONS.has(props.attribute.relation) && shouldLoadSavedRelations && !data;

    const handleLoadMore = () => {
      /**
       * The relations cache is shared by every instance of this field that targets the same
       * document (e.g. the edit view and the same document opened again inside the relation
       * modal), and another instance mounting resets it to page 1. Request the page that follows
       * the one actually held by the cache rather than `currentPage + 1`, otherwise the pages in
       * between would never be loaded.
       */
      const nextPage = (data?.pagination?.page ?? currentPage) + 1;

      if (nextPage === currentPage) {
        // Our query args already point at that page, so changing state would not fetch it
        refetch();
      } else {
        setCurrentPage(nextPage);
      }
    };

    const field = useField<RelationsFormValue>(props.name);
    const onChangeRelationField = field.onChange as (eventOrPath: string, value?: unknown) => void;
    const serverData = data?.results ?? EMPTY_RELATION_RESULTS;

    const isFetchingMoreRelations = isLoading || isFetching;

    const realServerRelationsCount = data?.pagination ? data.pagination.total : 0;

    /**
     * Items that are already connected, but reordered would be in
     * this list, so to get an accurate figure, we remove them.
     */
    const relationsConnected =
      (field.value?.connect ?? []).filter(
        (rel: Relation) => serverData.findIndex((relation) => relation.id === rel.id) === -1
      ).length ?? 0;
    const relationsDisconnected = field.value?.disconnect?.length ?? 0;

    const relationsCount = realServerRelationsCount + relationsConnected - relationsDisconnected;

    /**
     * This is it, the source of truth for reordering in conjunction with partial loading & updating
     * of relations. Relations on load are given __temp_key__ when fetched, because we don't want to
     * create brand new keys everytime the data updates, just keep adding them onto the newly loaded ones.
     */
    const relations = React.useMemo(() => {
      const ctx = {
        field: field.value,
        href: `../${COLLECTION_TYPES}/${targetModel}`,
        mainField: props.mainField,
        emptyLabel,
      };

      /**
       * Tidy up our data.
       */
      const withoutConnected = removeConnected(ctx)([...serverData]);
      const withoutDisconnected = removeDisconnected(ctx)(withoutConnected);
      const transformedRels = addLabelAndHref(ctx)(withoutDisconnected);

      /**
       * Connect items (e.g. from fill-from-locale) may lack href/label. Ensure they have them
       * so ListItem's getCollectionType(href) and display work correctly.
       */
      const connectItems = (field.value?.connect ?? []).map((rel: Relation) => {
        const urlLocaleParam = rel.locale ? `?plugins[i18n][locale]=${rel.locale}` : '';
        if (rel.href) return rel;

        const mainFieldValue = props.mainField
          ? (rel as RelationResult)[props.mainField.name]
          : undefined;
        const hasEmptyMainField = mainFieldValue === '' || mainFieldValue === null;

        return {
          ...rel,
          label: hasEmptyMainField
            ? getRelationLabel(rel, props.mainField, emptyLabel)
            : (rel.label ?? getRelationLabel(rel, props.mainField, emptyLabel)),
          href: `../${COLLECTION_TYPES}/${targetModel}/${rel.documentId}${urlLocaleParam}`,
        };
      });

      /**
       * THIS IS CRUCIAL. If you don't sort by the __temp_key__ which comes from fractional indexing
       * then the list will be in the wrong order.
       */
      return [...transformedRels, ...connectItems].sort((a, b) => {
        if (a.__temp_key__ < b.__temp_key__) return -1;
        if (a.__temp_key__ > b.__temp_key__) return 1;
        return 0;
      });
    }, [serverData, field.value, targetModel, props.mainField, emptyLabel]);

    const handleDisconnect = useHandleDisconnect(props.name, 'RelationsField');

    const handleConnect = React.useCallback<RelationsInputProps['onChange']>(
      (relation) => {
        const [lastItemInList] = relations.slice(-1);
        const item = {
          id: relation.id,
          apiData: {
            id: relation.id,
            documentId: relation.documentId,
            locale: relation.locale,
            isTemporary: true,
          },
          status: relation.status,
          /**
           * If there's a last item, that's the first key we use to generate out next one.
           */
          __temp_key__: generateNKeysBetween(lastItemInList?.__temp_key__ ?? null, null, 1)[0],
          // Fallback to `id` if there is no `mainField` value, which will overwrite the above `id` property with the exact same data.
          [props.mainField?.name ?? 'documentId']: relation[props.mainField?.name ?? 'documentId'],
          label: getRelationLabel(relation, props.mainField, emptyLabel),
          href: `../${COLLECTION_TYPES}/${targetModel}/${relation.documentId}?${relation.locale ? `plugins[i18n][locale]=${relation.locale}` : ''}`,
        };

        if (ONE_WAY_RELATIONS.has(props.attribute.relation)) {
          // Remove any existing relation so they can be replaced with the new one
          field.value?.connect?.forEach(handleDisconnect);
          relations.forEach(handleDisconnect);

          onChangeRelationField(`${props.name}.connect`, [item]);
        } else {
          onChangeRelationField(`${props.name}.connect`, [...(field.value?.connect ?? []), item]);
        }
      },
      [
        emptyLabel,
        field,
        handleDisconnect,
        onChangeRelationField,
        props.attribute.relation,
        props.mainField,
        props.name,
        relations,
        targetModel,
      ]
    );

    const targetReadPermissions = React.useMemo(
      () => [{ action: 'plugin::content-manager.explorer.read', subject: targetModel }],
      [targetModel]
    );
    const { allowedActions: targetAllowedActions, isLoading: isLoadingTargetPermissions } =
      useRBAC(targetReadPermissions);
    const canReadTargetModel = !isLoadingTargetPermissions && Boolean(targetAllowedActions.canRead);
    // Keep the link while permissions load, so it doesn't flash as plain text
    const canOpenRelations = isLoadingTargetPermissions || canReadTargetModel;

    return (
      <Flex
        ref={composedRefs}
        direction="column"
        gap={3}
        justifyContent="space-between"
        alignItems="stretch"
        wrap="wrap"
      >
        <StyledFlex direction="column" alignItems="start" gap={2} width="100%">
          <MemoizedRelationsComboboxInput
            disabled={isDisabled || isWaitingForSavedRelation}
            // NOTE: we should not default to using the documentId if the component is being created (componentUID is undefined)
            id={id}
            label={`${label} ${relationsCount > 0 ? `(${relationsCount})` : ''}`}
            model={model}
            onChange={handleConnect}
            isRelatedToCurrentDocument={isRelatedToCurrentDocument}
            {...props}
          />
          {data?.pagination && data.pagination.pageCount > data.pagination.page ? (
            <TextButton
              disabled={isFetchingMoreRelations}
              onClick={handleLoadMore}
              loading={isFetchingMoreRelations}
              startIcon={<ArrowClockwise />}
              // prevent the label from line-wrapping
              shrink={0}
            >
              {formatMessage({
                id: getTranslation('relation.loadMore'),
                defaultMessage: 'Load More',
              })}
            </TextButton>
          ) : null}
        </StyledFlex>
        <MemoizedRelationsList
          data={relations}
          serverData={serverData}
          disabled={isDisabled}
          name={props.name}
          isLoading={isFetchingMoreRelations}
          relationType={props.attribute.relation}
          targetModel={targetModel}
          documentParams={currentDocumentMeta.params}
          mainField={props.mainField}
          canReadTargetModel={canReadTargetModel}
          canOpenRelations={canOpenRelations}
        />
        {isError ? (
          <Typography variant="pi" textColor="danger600">
            {formatMessage({
              id: 'anErrorOccurred',
              defaultMessage: 'Whoops! Something went wrong. Please, try again.',
            })}
          </Typography>
        ) : null}
      </Flex>
    );
  }
);

/**
 * TODO: this can be removed once we stop shipping Inputs with
 * labels wrapped round in DS@2.
 */
const StyledFlex = styled<FlexComponent>(Flex)`
  & > div {
    width: 100%;
  }
`;

/* -------------------------------------------------------------------------------------------------
 * Relation Transformations
 * -----------------------------------------------------------------------------------------------*/

interface TransformationContext extends Pick<RelationsFieldProps, 'mainField'> {
  field?: RelationsFormValue;
  href: string;
  emptyLabel: string;
}

/**
 * If it's in the connected array, it can get out of our data array,
 * we'll be putting it back in later and sorting it anyway.
 */
const removeConnected =
  ({ field }: TransformationContext) =>
  (relations: RelationResult[]) => {
    return relations.filter((relation) => {
      const connectedRelations = field?.connect ?? [];

      return connectedRelations.findIndex((rel) => rel.id === relation.id) === -1;
    });
  };

/**
 * @description Removes relations that are in the `disconnect` array of the field
 */
const removeDisconnected =
  ({ field }: TransformationContext) =>
  (relations: RelationResult[]): RelationResult[] =>
    relations.filter((relation) => {
      const disconnectedRelations = field?.disconnect ?? [];

      return disconnectedRelations.findIndex((rel) => rel.id === relation.id) === -1;
    });

/**
 * @description Adds a label and href to the relation object we use this to render
 * a better UI where we can link to the relation and display a human-readable label.
 */
const addLabelAndHref =
  ({ mainField, href, emptyLabel }: TransformationContext) =>
  (relations: RelationResult[]): Relation[] =>
    relations.map((relation) => {
      return {
        ...relation,
        // Fallback to `id` if there is no `mainField` value, which will overwrite the above `documentId` property with the exact same data.
        [mainField?.name ?? 'documentId']: relation[mainField?.name ?? 'documentId'],
        label: getRelationLabel(relation, mainField, emptyLabel),
        href: `${href}/${relation.documentId}?${relation.locale ? `plugins[i18n][locale]=${relation.locale}` : ''}`,
      };
    });

/* -------------------------------------------------------------------------------------------------
 * RelationsInput
 * -----------------------------------------------------------------------------------------------*/
interface RelationsInputProps extends Omit<RelationsFieldProps, 'type'> {
  id?: string;
  model: string;
  isRelatedToCurrentDocument: boolean;
  onChange: (
    relation: Pick<RelationResult, 'documentId' | 'id' | 'locale' | 'status'> & {
      [key: string]: unknown;
    }
  ) => void;
}

/**
 * @description Contains all the logic for the combobox that can search
 * for relations and then add them to the field's connect array.
 */
const RelationsInput = ({
  hint,
  id,
  model,
  label,
  labelAction,
  name,
  mainField,
  placeholder,
  required,
  unique: _unique,
  'aria-label': _ariaLabel,
  onChange,
  isRelatedToCurrentDocument,
  ...props
}: RelationsInputProps) => {
  const [searchParams, setSearchParams] = React.useState({
    _q: '',
    page: 1,
  });
  const { toggleNotification } = useNotification();
  const { currentDocumentMeta } = useDocumentContext('RelationsInput');
  const { formatMessage } = useIntl();

  const field = useField<RelationsFormValue>(name);
  // @ts-expect-error – `targetModel` exists on supported non-morph relations (morph is disabled).
  const targetModel = props.attribute.targetModel;

  const searchParamsDebounced = useDebounce(searchParams, 300);
  const [searchForTrigger, { data, isLoading, isFetching, isError, error: searchError }] =
    useLazySearchRelationsQuery();
  // Refetching a failed search reports `isError: false` and `isLoading: true` until it settles.
  // Keep showing the previous error meanwhile instead of flashing the loading state.
  const isRetryingFailedSearch = isFetching && searchError !== undefined;

  /**
   * The options are only needed once the combobox has been opened. Searching when the field
   * mounts would send one request per relation field of the document on load.
   */
  const [hasBeenOpened, setHasBeenOpened] = React.useState(false);
  const handleOpen = React.useCallback(
    (search: string) => {
      if (!hasBeenOpened) {
        // Enabling the search sends it: searching again here would send the same request twice.
        setHasBeenOpened(true);
        return;
      }

      setSearchParams((params) => ({ ...params, _q: search, page: 1 }));
    },
    [hasBeenOpened]
  );

  /**
   * Because we're using a lazy query, we need to trigger the search
   * when the combobox is first opened and when the search params change.
   * We also need to trigger the search when the field value changes
   * so that we can filter out the relations that are already connected.
   */
  React.useEffect(() => {
    /**
     * The `name` prop is a complete path to the field, e.g. `field1.field2.field3`.
     * Where the above example would a nested field within two components, however
     * we only require the field on the component not the complete path since we query
     * individual components. Therefore we split the string and take the last item.
     */
    const [targetField] = name.split('.').slice(-1);

    // Return early if there is no relation to the document
    if (!isRelatedToCurrentDocument || !hasBeenOpened) return;

    searchForTrigger({
      model,
      targetField,
      params: {
        ...currentDocumentMeta.params,
        id: id ?? '',
        pageSize: 10,
        idsToInclude: field.value?.disconnect?.map((rel) => rel.id.toString()) ?? [],
        idsToOmit: field.value?.connect?.map((rel) => rel.id.toString()) ?? [],
        ...searchParamsDebounced,
      },
    });
  }, [
    field.value?.connect,
    field.value?.disconnect,
    id,
    model,
    name,
    searchForTrigger,
    searchParamsDebounced,
    isRelatedToCurrentDocument,
    hasBeenOpened,
    currentDocumentMeta.params,
  ]);

  const hasNextPage = data?.pagination ? data.pagination.page < data.pagination.pageCount : false;

  const handleChange = React.useCallback(
    (relationId?: string) => {
      if (!relationId) {
        return;
      }

      const options = data?.results ?? [];
      const relation = options.find((opt) => opt.id.toString() === relationId);

      if (!relation) {
        // This is very unlikely to happen, but it ensures we don't have any data for.
        console.error(
          "You've tried to add a relation with an id that does not exist in the options you can see, this is likely a bug with Strapi. Please open an issue."
        );

        toggleNotification({
          message: formatMessage({
            id: getTranslation('relation.error-adding-relation'),
            defaultMessage: 'An error occurred while trying to add the relation.',
          }),
          type: 'danger',
        });

        return;
      }

      /**
       * You need to give this relation a correct _temp_key_ but
       * this component doesn't know about those ones, you can't rely
       * on the connect array because that doesn't hold items that haven't
       * moved. So use a callback to fill in the gaps when connecting.
       *
       */
      onChange(relation);
      setSearchParams({ _q: '', page: 1 });
    },
    [data, formatMessage, onChange, toggleNotification]
  );

  const relation = React.useMemo(
    () =>
      ({
        collectionType: COLLECTION_TYPES,
        model: targetModel,
        documentId: '',
        params: currentDocumentMeta.params,
      }) as DocumentMeta,
    [currentDocumentMeta.params, targetModel]
  );

  const {
    permissions = [],
    isLoading: isLoadingPermissions,
    error,
  } = useRBAC(
    PERMISSIONS.map((action) => ({
      action,
      subject: relation.model,
    }))
  );

  if (error) {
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

  return (
    <Field.Root error={field.error} hint={hint} name={name} required={required}>
      <Field.Label action={labelAction}>{label}</Field.Label>
      <DocumentRBAC permissions={permissions} model={relation.model}>
        <MemoizedRelationModalWithContext
          relation={relation}
          name={name}
          placeholder={placeholder}
          hasNextPage={hasNextPage}
          isLoadingPermissions={isLoadingPermissions}
          isLoadingSearchRelations={isLoading && !isRetryingFailedSearch}
          isSearchRelationsError={isError || isRetryingFailedSearch}
          handleChange={handleChange}
          setSearchParams={setSearchParams}
          onOpen={handleOpen}
          data={data}
          mainField={mainField}
          fieldValue={field.value}
          {...props}
        />
      </DocumentRBAC>
      <Field.Error />
      <Field.Hint />
    </Field.Root>
  );
};

const MemoizedRelationsComboboxInput = React.memo(RelationsInput);

interface RelationModalWithContextProps extends Omit<
  RelationsInputProps,
  'onChange' | 'label' | 'model' | 'isRelatedToCurrentDocument'
> {
  relation: DocumentMeta;
  hasNextPage: boolean;
  isLoadingSearchRelations: boolean;
  isSearchRelationsError: boolean;
  isLoadingPermissions: boolean;
  handleChange: (relationId?: string) => void;
  onOpen: (search: string) => void;
  data?: FindAvailable.Response;
  fieldValue?: RelationsFormValue;
  setSearchParams: React.Dispatch<
    React.SetStateAction<{
      _q: string;
      page: number;
    }>
  >;
}

const RelationModalWithContext = ({
  relation,
  name,
  placeholder,
  hasNextPage,
  isLoadingSearchRelations,
  isSearchRelationsError,
  isLoadingPermissions,
  handleChange,
  mainField,
  setSearchParams,
  onOpen,
  fieldValue,
  data,
  ...props
}: RelationModalWithContextProps) => {
  const [textValue, setTextValue] = React.useState<string | undefined>('');
  const relationOptionValuePrefix = `${React.useId()}-relation-option-`;
  const { formatMessage } = useIntl();
  const emptyLabel = formatMessage({
    id: 'content-manager.containers.empty-label',
    defaultMessage: 'Untitled',
  });
  const canCreate = useDocumentRBAC('RelationModalWrapper', (state) => state.canCreate);
  const { schema: targetSchema } = useContentTypeSchema(relation.model);
  const isTargetSingleType = targetSchema?.kind === 'singleType';
  const fieldRef = useFocusInputField<HTMLInputElement>(name);
  const componentUID = useComponent('RelationsField', (state) => state.uid);
  const getParentFormValues = useForm('RelationModalWrapper', (state) => state.getValues);
  const getParentFormValuesWithCurrentRelation = () => {
    return setIn(getParentFormValues(), name, fieldValue);
  };
  const setParentFormValue = useForm('RelationModalWrapper', (state) => state.onChange);

  const handleLoadMore = () => {
    if (!data || !data.pagination) {
      return;
    } else if (data.pagination.page < data.pagination.pageCount) {
      setSearchParams((s) => ({ ...s, page: s.page + 1 }));
    }
  };

  const options = data?.results ?? [];

  React.useLayoutEffect(() => {
    setTextValue('');
  }, [fieldValue]);

  const handleSearch = async (search: string) => {
    setSearchParams((s) => ({ ...s, _q: search, page: 1 }));
  };
  return (
    <RelationModalRenderer>
      {({ dispatch }) => (
        <Combobox
          ref={fieldRef}
          creatable={isTargetSingleType ? false : 'visible'}
          creatableDisabled={!canCreate}
          createMessage={() =>
            formatMessage({
              id: getTranslation('relation.create'),
              defaultMessage: 'Create a relation',
            })
          }
          onCreateOption={() => {
            if (canCreate && !isTargetSingleType) {
              dispatch({
                type: 'GO_TO_RELATION',
                payload: {
                  document: relation,
                  shouldBypassConfirmation: false,
                  fieldToConnect: name,
                  fieldToConnectUID: componentUID,
                  getParentFormValues: getParentFormValuesWithCurrentRelation,
                  setParentFormValue,
                },
              });
            }
          }}
          creatableStartIcon={<Plus fill="neutral500" />}
          name={name}
          autocomplete={{ type: 'list', filter: 'contains' }}
          placeholder={
            placeholder ||
            formatMessage({
              id: getTranslation('relation.add'),
              defaultMessage: 'Add relation',
            })
          }
          hasMoreItems={hasNextPage}
          loading={isLoadingSearchRelations || isLoadingPermissions}
          onOpenChange={(isOpen) => {
            // Selecting an option closes the list while `textValue` still holds its label.
            // Searching on close would omit that option and cache an empty result.
            if (isOpen) {
              onOpen(textValue ?? '');
            }
          }}
          noOptionsMessage={() =>
            isSearchRelationsError
              ? formatMessage({
                  id: 'anErrorOccurred',
                  defaultMessage: 'Whoops! Something went wrong. Please, try again.',
                })
              : formatMessage({
                  id: getTranslation('relation.notAvailable'),
                  defaultMessage: 'No relations available',
                })
          }
          loadingMessage={formatMessage({
            id: getTranslation('relation.isLoading'),
            defaultMessage: 'Relations are loading',
          })}
          onLoadMore={handleLoadMore}
          textValue={textValue}
          onChange={(value) => {
            if (!value?.startsWith(relationOptionValuePrefix)) {
              return;
            }

            handleChange(value.slice(relationOptionValuePrefix.length));
          }}
          onTextValueChange={(text) => {
            setTextValue(text);
          }}
          onInputChange={(event) => {
            handleSearch(event.currentTarget.value);
          }}
          {...props}
        >
          {options?.map((opt) => {
            const textValue = getRelationLabel(opt, mainField, emptyLabel);

            return (
              <ComboboxOption
                key={opt.id}
                value={`${relationOptionValuePrefix}${opt.id}`}
                textValue={textValue}
              >
                <Flex gap={2} justifyContent="space-between">
                  <Flex gap={2} width={0} flex={1} minWidth={0}>
                    <LinkIcon fill="neutral500" style={{ flexShrink: 0 }} />
                    <Typography ellipsis>{textValue}</Typography>
                  </Flex>
                  {opt.status ? <DocumentStatus status={opt.status} shrink={0} /> : null}
                </Flex>
              </ComboboxOption>
            );
          })}
        </Combobox>
      )}
    </RelationModalRenderer>
  );
};

const MemoizedRelationModalWithContext = React.memo(RelationModalWithContext);

/* -------------------------------------------------------------------------------------------------
 * RelationsList
 * -----------------------------------------------------------------------------------------------*/
const RELATION_ITEM_HEIGHT = 50;
const RELATION_GUTTER = 4;

interface RelationsListProps extends Pick<RelationsFieldProps, 'disabled' | 'name'> {
  data: Relation[];
  isLoading?: boolean;
  relationType: Schema.Attribute.RelationKind.Any;
  /**
   * The existing relations connected on the server. We need these to diff against.
   */
  serverData: RelationResult[];
  targetModel: string;
  documentParams?: DocumentMeta['params'];
  mainField?: MainField;
  canReadTargetModel?: boolean;
  canOpenRelations: boolean;
}

const RelationsList = ({
  data,
  serverData,
  disabled,
  name,
  isLoading,
  relationType,
  targetModel,
  documentParams,
  mainField,
  canReadTargetModel = false,
  canOpenRelations,
}: RelationsListProps) => {
  const ariaDescriptionId = React.useId();
  const { formatMessage } = useIntl();
  const listRef = React.useRef<FixedSizeList>(null);
  const outerListRef = React.useRef<HTMLUListElement>(null);
  const [overflow, setOverflow] = React.useState<'top' | 'bottom' | 'top-bottom'>();
  const [liveText, setLiveText] = React.useState('');
  const field = useField<RelationsFormValue>(name);
  const onChangeRelationField = field.onChange as (eventOrPath: string, value?: unknown) => void;

  React.useEffect(() => {
    if (data.length <= RELATIONS_TO_DISPLAY) {
      return setOverflow(undefined);
    }

    const handleNativeScroll = (e: Event) => {
      const el = e.target as HTMLUListElement;
      const parentScrollContainerHeight = (el.parentNode as HTMLDivElement).scrollHeight;
      const maxScrollBottom = el.scrollHeight - el.scrollTop;

      if (el.scrollTop === 0) {
        return setOverflow('bottom');
      }

      if (maxScrollBottom === parentScrollContainerHeight) {
        return setOverflow('top');
      }

      return setOverflow('top-bottom');
    };

    const outerListRefCurrent = outerListRef?.current;

    if (!isLoading && data.length > 0 && outerListRefCurrent) {
      outerListRef.current.addEventListener('scroll', handleNativeScroll);
    }

    return () => {
      if (outerListRefCurrent) {
        outerListRefCurrent.removeEventListener('scroll', handleNativeScroll);
      }
    };
  }, [isLoading, data.length]);

  const getItemPos = React.useCallback(
    (index: number) => `${index + 1} of ${data.length}`,
    [data.length]
  );

  const handleMoveItem = React.useCallback<NonNullable<UseDragAndDropOptions['onMoveItem']>>(
    (newIndex, oldIndex) => {
      const item = data[oldIndex];

      setLiveText(
        formatMessage(
          {
            id: getTranslation('dnd.reorder'),
            defaultMessage: '{item}, moved. New position in list: {position}.',
          },
          {
            item: item.label ?? item.documentId,
            position: getItemPos(newIndex),
          }
        )
      );

      /**
       * Splicing mutates the array, so we need to create a new array
       */
      const newData = [...data];
      const currentRow = data[oldIndex];

      const startKey =
        oldIndex > newIndex ? newData[newIndex - 1]?.__temp_key__ : newData[newIndex]?.__temp_key__;
      const endKey =
        oldIndex > newIndex ? newData[newIndex]?.__temp_key__ : newData[newIndex + 1]?.__temp_key__;

      /**
       * We're moving the relation between two other relations, so
       * we need to generate a new key that keeps the order
       */
      const [newKey] = generateNKeysBetween(startKey, endKey, 1);

      newData.splice(oldIndex, 1);
      newData.splice(newIndex, 0, { ...currentRow, __temp_key__: newKey });

      /**
       * Now we diff against the server to understand what's different so we
       * can keep the connect array nice and tidy. It also needs reversing because
       * we reverse the relations from the server in the first place.
       */
      const connectedRelations = newData
        .reduce<Relation[]>((acc, relation, currentIndex, array) => {
          const relationOnServer = serverData.find((oldRelation) => oldRelation.id === relation.id);

          const relationInFront = array[currentIndex + 1];

          if (!relationOnServer || relationOnServer.__temp_key__ !== relation.__temp_key__) {
            const position =
              currentIndex === 0
                ? { start: true }
                : relationInFront
                  ? {
                      before: relationInFront.documentId ?? relationInFront.apiData?.documentId,
                      locale: relationInFront.locale,
                      status:
                        'publishedAt' in relationInFront && relationInFront.publishedAt
                          ? ('published' as Relation['status'])
                          : ('draft' as Relation['status']),
                    }
                  : { end: true };

            const relationWithPosition: Relation = {
              ...relation,
              apiData: {
                id: relation.id,
                documentId: relation.documentId ?? relation.apiData?.documentId ?? '',
                locale: relation.locale || relation.apiData?.locale,
                isTemporary: relation.apiData?.isTemporary,
                position,
              },
            };

            return [...acc, relationWithPosition];
          }

          return acc;
        }, [])
        .toReversed();

      onChangeRelationField(`${name}.connect`, connectedRelations);
    },
    [data, serverData, name, formatMessage, getItemPos, onChangeRelationField]
  );

  const handleGrabItem = React.useCallback<NonNullable<UseDragAndDropOptions['onGrabItem']>>(
    (index) => {
      const item = data[index];

      setLiveText(
        formatMessage(
          {
            id: getTranslation('dnd.grab-item'),
            defaultMessage: `{item}, grabbed. Current position in list: {position}. Press up and down arrow to change position, Spacebar to drop, Escape to cancel.`,
          },
          {
            item: item.label ?? item.documentId,
            position: getItemPos(index),
          }
        )
      );
    },
    [data, formatMessage, getItemPos]
  );

  const handleDropItem = React.useCallback<NonNullable<UseDragAndDropOptions['onDropItem']>>(
    (index) => {
      const { href: _href, label, ...item } = data[index];

      setLiveText(
        formatMessage(
          {
            id: getTranslation('dnd.drop-item'),
            defaultMessage: `{item}, dropped. Final position in list: {position}.`,
          },
          {
            item: label ?? item.documentId,
            position: getItemPos(index),
          }
        )
      );
    },
    [data, formatMessage, getItemPos]
  );

  const handleCancel = React.useCallback<NonNullable<UseDragAndDropOptions['onCancel']>>(
    (index) => {
      const item = data[index];

      setLiveText(
        formatMessage(
          {
            id: getTranslation('dnd.cancel-item'),
            defaultMessage: '{item}, dropped. Re-order cancelled.',
          },
          {
            item: item.label ?? item.documentId,
          }
        )
      );
    },
    [data, formatMessage]
  );

  const handleDisconnect = useHandleDisconnect(name, 'RelationsList');

  /**
   * These relation types will only ever have one item
   * in their list, so you can't reorder a single item!
   */
  const canReorder = !ONE_WAY_RELATIONS.has(relationType);

  const dynamicListHeight =
    data.length > RELATIONS_TO_DISPLAY
      ? Math.min(data.length, RELATIONS_TO_DISPLAY) * (RELATION_ITEM_HEIGHT + RELATION_GUTTER) +
        RELATION_ITEM_HEIGHT / 2
      : Math.min(data.length, RELATIONS_TO_DISPLAY) * (RELATION_ITEM_HEIGHT + RELATION_GUTTER);

  const itemData = React.useMemo(
    () => ({
      ariaDescribedBy: ariaDescriptionId,
      canDrag: canReorder,
      disabled,
      documentParams,
      handleCancel,
      handleDropItem,
      handleGrabItem,
      handleMoveItem,
      name,
      handleDisconnect,
      relations: data,
      targetModel,
      mainField,
      canReadTargetModel,
      canOpenRelations,
    }),
    [
      ariaDescriptionId,
      canReorder,
      disabled,
      documentParams,
      handleCancel,
      handleDisconnect,
      handleDropItem,
      handleGrabItem,
      handleMoveItem,
      name,
      data,
      targetModel,
      mainField,
      canReadTargetModel,
      canOpenRelations,
    ]
  );

  return (
    <ShadowBox $overflowDirection={overflow}>
      <VisuallyHidden id={ariaDescriptionId}>
        {formatMessage({
          id: getTranslation('dnd.instructions'),
          defaultMessage: `Press spacebar to grab and re-order`,
        })}
      </VisuallyHidden>
      <VisuallyHidden aria-live="assertive">{liveText}</VisuallyHidden>
      {/* @ts-expect-error – width is expected, but we've not needed to pass it before. */}
      <FixedSizeList
        height={dynamicListHeight}
        ref={listRef}
        outerRef={outerListRef}
        itemCount={data.length}
        itemSize={RELATION_ITEM_HEIGHT + RELATION_GUTTER}
        itemData={itemData}
        itemKey={(index) => data[index].id}
        innerElementType="ol"
      >
        {ListItem}
      </FixedSizeList>
    </ShadowBox>
  );
};

const MemoizedRelationsList = React.memo(RelationsList);

const ShadowBox = styled<BoxComponent>(Box)<{
  $overflowDirection?: 'top-bottom' | 'top' | 'bottom';
}>`
  position: relative;
  overflow: hidden;
  flex: 1;

  &:before,
  &:after {
    position: absolute;
    width: 100%;
    height: 4px;
    z-index: 1;
  }

  &:before {
    /* TODO: as for DS Table component we would need this to be handled by the DS theme */
    content: '';
    background: linear-gradient(rgba(3, 3, 5, 0.2) 0%, rgba(0, 0, 0, 0) 100%);
    top: 0;
    opacity: ${({ $overflowDirection }) =>
      $overflowDirection === 'top-bottom' || $overflowDirection === 'top' ? 1 : 0};
    transition: opacity 0.2s ease-in-out;
  }

  &:after {
    /* TODO: as for DS Table component we would need this to be handled by the DS theme */
    content: '';
    background: linear-gradient(0deg, rgba(3, 3, 5, 0.2) 0%, rgba(0, 0, 0, 0) 100%);
    bottom: 0;
    opacity: ${({ $overflowDirection }) =>
      $overflowDirection === 'top-bottom' || $overflowDirection === 'bottom' ? 1 : 0};
    transition: opacity 0.2s ease-in-out;
  }
`;

/* -------------------------------------------------------------------------------------------------
 * ListItem
 * -----------------------------------------------------------------------------------------------*/

interface ListItemProps extends Pick<ListChildComponentProps, 'style' | 'index'> {
  data: {
    ariaDescribedBy: string;
    canDrag?: boolean;
    disabled?: boolean;
    handleCancel: UseDragAndDropOptions['onCancel'];
    handleDropItem: UseDragAndDropOptions['onDropItem'];
    handleGrabItem: UseDragAndDropOptions['onGrabItem'];
    handleMoveItem: UseDragAndDropOptions['onMoveItem'];
    handleDisconnect: (relation: Relation) => void;
    name: string;
    relations: Relation[];
    targetModel: string;
    documentParams?: DocumentMeta['params'];
    mainField?: MainField;
    canReadTargetModel: boolean;
    canOpenRelations: boolean;
  };
}

const RelationRow = styled<FlexComponent>(Flex)`
  padding-top: calc(${({ theme }) => theme.spaces[1]} - 1px); // minus the border width
  padding-bottom: calc(${({ theme }) => theme.spaces[1]} - 1px); // minus the border width

  ${({ theme }) => theme.breakpoints.medium} {
    padding-top: ${({ theme }) => theme.spaces[2]};
    padding-bottom: ${({ theme }) => theme.spaces[2]};
  }
`;

const ListItem = React.memo(({ data, index, style }: ListItemProps) => {
  const {
    ariaDescribedBy,
    canDrag = false,
    disabled = false,
    handleCancel,
    handleDisconnect,
    handleDropItem,
    handleGrabItem,
    handleMoveItem,
    name,
    relations,
    targetModel,
    documentParams,
    mainField,
    canReadTargetModel,
    canOpenRelations,
  } = data;
  const isDesktop = useIsDesktop();

  const { formatMessage } = useIntl();
  const emptyLabel = formatMessage({
    id: 'content-manager.containers.empty-label',
    defaultMessage: 'Untitled',
  });

  const {
    href,
    id,
    label: originalLabel,
    status: originalStatus,
    documentId,
    apiData,
    locale,
  } = relations[index];

  /**
   * The code above attempts to retrieve the updated value of a relation that has not yet been saved.
   * This is necessary when a relation modal is opened, and the mainField or its status is updated.
   * These changes need to be reflected in the initial relation field.
   */
  const collectionType = getCollectionType(href)!;
  const isTemporary = apiData?.isTemporary ?? false;
  const { document } = useDocument(
    {
      collectionType,
      model: targetModel,
      documentId: documentId ?? apiData?.documentId,
      params: documentParams,
    },
    { skip: !isTemporary || !canReadTargetModel }
  );
  const label =
    isTemporary && document ? getRelationLabel(document, mainField, emptyLabel) : originalLabel;
  const status = isTemporary && document ? document?.status : originalStatus;

  const [{ handlerId, isDragging, handleKeyDown }, relationRef, dropRef, dragRef, dragPreviewRef] =
    useDragAndDrop<number, Omit<RelationDragPreviewProps, 'width'>, HTMLDivElement>(
      canDrag && !disabled,
      {
        type: `${ItemTypes.RELATION}_${name}`,
        index,
        item: {
          displayedValue: label,
          status,
          id: id,
          index,
        },
        onMoveItem: handleMoveItem,
        onDropItem: handleDropItem,
        onGrabItem: handleGrabItem,
        onCancel: handleCancel,
        dropSensitivity: DROP_SENSITIVITY.REGULAR,
      }
    );

  const composedRefs = useComposedRefs<HTMLDivElement>(relationRef, dragRef);

  React.useEffect(() => {
    dragPreviewRef(getEmptyImage());
  }, [dragPreviewRef]);

  const safeDocumentId = documentId ?? apiData?.documentId;
  const relationLocale = locale ?? apiData?.locale;
  const [{ query }] = useQueryParams<{ plugins?: Record<string, unknown> }>();
  const documentMeta = React.useMemo(
    () =>
      ({
        documentId: safeDocumentId,
        model: targetModel,
        collectionType: getCollectionType(href)!,
        params: {
          // The plugin params of the page follow the related document, as in its full page URL
          ...buildValidParams({ plugins: query.plugins }),
          locale: relationLocale ?? documentParams?.locale ?? null,
        },
      }) as DocumentMeta,
    [safeDocumentId, href, relationLocale, documentParams, targetModel, query.plugins]
  );

  return (
    <Box
      style={style}
      tag="li"
      ref={dropRef}
      aria-describedby={ariaDescribedBy}
      cursor={canDrag ? 'all-scroll' : 'default'}
    >
      {isDragging ? (
        <RelationItemPlaceholder />
      ) : (
        <RelationRow
          paddingTop={2}
          paddingBottom={2}
          paddingLeft={canDrag ? 2 : 4}
          paddingRight={4}
          hasRadius
          borderColor="neutral200"
          background={disabled ? 'neutral150' : 'neutral0'}
          justifyContent="space-between"
          ref={composedRefs}
          data-handler-id={handlerId}
        >
          <FlexWrapper gap={1}>
            {canDrag && isDesktop ? (
              <IconButton
                tag="div"
                role="button"
                tabIndex={0}
                withTooltip={false}
                label={formatMessage({
                  id: getTranslation('components.RelationInput.icon-button-aria-label'),
                  defaultMessage: 'Drag',
                })}
                variant="ghost"
                onKeyDown={handleKeyDown}
                disabled={disabled}
              >
                <Drag />
              </IconButton>
            ) : null}
            <Flex width="100%" minWidth={0} gap={4} justifyContent="space-between">
              <Box flex={1} minWidth={0} paddingTop={1} paddingBottom={1}>
                {canOpenRelations ? (
                  <RelationModalRenderer relation={documentMeta}>{label}</RelationModalRenderer>
                ) : (
                  <Typography ellipsis>{label}</Typography>
                )}
              </Box>
              {status ? <DocumentStatus status={status} /> : null}
            </Flex>
          </FlexWrapper>
          <Box paddingLeft={4}>
            <IconButton
              onClick={() => handleDisconnect(relations[index])}
              disabled={disabled}
              label={formatMessage({
                id: getTranslation('relation.disconnect'),
                defaultMessage: 'Remove',
              })}
              variant="ghost"
              size="S"
            >
              <Cross />
            </IconButton>
          </Box>
        </RelationRow>
      )}
    </Box>
  );
});

const FlexWrapper = styled<FlexComponent>(Flex)`
  width: 100%;
  /* Used to prevent endAction to be pushed out of container */
  min-width: 0;

  & > div[role='button'] {
    cursor: all-scroll;
  }
`;

const DisconnectButton = styled.button`
  svg path {
    fill: ${({ theme, disabled }) =>
      disabled ? theme.colors.neutral600 : theme.colors.neutral500};
  }

  &:hover svg path,
  &:focus svg path {
    fill: ${({ theme, disabled }) => !disabled && theme.colors.neutral600};
  }
`;

const LinkEllipsis = styled(Link)`
  display: block;

  & > span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    display: block;
  }
`;

const RelationItemPlaceholder = () => (
  <Box
    paddingTop={2}
    paddingBottom={2}
    paddingLeft={4}
    paddingRight={4}
    hasRadius
    borderStyle="dashed"
    borderColor="primary600"
    borderWidth="1px"
    background="primary100"
    height={`calc(100% - ${RELATION_GUTTER}px)`}
  />
);

const MemoizedRelationsField = React.memo(RelationsField);

export { MemoizedRelationsField as RelationsInput, FlexWrapper, DisconnectButton, LinkEllipsis };
export type { RelationsFieldProps };
