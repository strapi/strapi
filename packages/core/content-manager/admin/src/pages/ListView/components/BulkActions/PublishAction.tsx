import * as React from 'react';

import {
  FormErrors,
  getYupValidationErrors,
  Table,
  useQueryParams,
  useStrapiApp,
  useTable,
} from '@strapi/admin/strapi-admin';
import {
  Box,
  Button,
  Flex,
  IconButton,
  Loader,
  Modal,
  Tooltip,
  Typography,
  TypographyComponent,
  RawTable,
  Tr,
  Td,
  Tbody,
} from '@strapi/design-system';
import { ArrowsCounterClockwise, CheckCircle, CrossCircle, Pencil } from '@strapi/icons';
import { useIntl, type IntlShape, type MessageDescriptor } from 'react-intl';
import { Link, useLocation } from 'react-router-dom';
import { styled } from 'styled-components';
import { ValidationError } from 'yup';

import { COLLECTION_TYPES } from '../../../../constants/collections';
import { HOOKS } from '../../../../constants/hooks';
import { useDocumentRBAC } from '../../../../features/DocumentRBAC';
import { useContentTypeSchema } from '../../../../hooks/useContentTypeSchema';
import { useDocumentActions } from '../../../../hooks/useDocumentActions';
import { useDocLayout } from '../../../../hooks/useDocumentLayout';
import { contentManagerApi } from '../../../../services/api';
import {
  useGetDocumentsForValidationQuery,
  usePublishManyDocumentsMutation,
} from '../../../../services/documents';
import { buildValidParams } from '../../../../utils/api';
import { getTranslation } from '../../../../utils/translations';
import { createYupSchema } from '../../../../utils/validation';
import { DocumentStatus } from '../../../EditView/components/DocumentStatus';
import { transformDocument } from '../../../EditView/utils/data';

import { ConfirmDialogPublishAll, ConfirmDialogPublishAllProps } from './ConfirmBulkActionDialog';

import type {
  InjectableBulkPublishHeader,
  InjectBulkPublishColumnsArgs,
} from '../../../../constants/hooks';
import type { BulkActionComponent } from '../../../../content-manager';
import type { Document } from '../../../../hooks/useDocument';
import type { ListCellMeta } from '../../../../hooks/useDocumentLayout';
import type { UID } from '@strapi/types';

const EMPTY_ROWS_TO_DISPLAY: NonNullable<SelectedEntriesTableContentProps['rowsToDisplay']> = [];
const EMPTY_ENTRIES_TO_PUBLISH: NonNullable<SelectedEntriesTableContentProps['entriesToPublish']> =
  [];
const EMPTY_VALIDATION_ERRORS: NonNullable<SelectedEntriesTableContentProps['validationErrors']> =
  {};

type ContentManagerQueryPlugins = {
  i18n?: {
    locale?: string;
  };
} & Record<string, Record<string, unknown> | undefined>;

const TypographyMaxWidth = styled<TypographyComponent>(Typography)`
  max-width: 300px;
`;

const TableComponent = styled(RawTable)`
  width: 100%;
  table-layout: fixed;
  td:first-child {
    border-right: 1px solid ${({ theme }) => theme.colors.neutral150};
  }
  td:first-of-type {
    padding: ${({ theme }) => theme.spaces[4]};
  }
`;

/* -------------------------------------------------------------------------------------------------
 * EntryValidationText
 * -----------------------------------------------------------------------------------------------*/

export const formatErrorMessages = (
  errors: FormErrors,
  parentKey: string,
  formatMessage: IntlShape['formatMessage']
): string[] => {
  if (!errors) return [];

  const messages: string[] = [];

  Object.entries(errors).forEach(([key, value]) => {
    const currentKey = parentKey ? `${parentKey}.${key}` : key;

    if (!value) return;
    const isErrorMessageDescriptor =
      typeof value === 'object' && 'id' in value && 'defaultMessage' in value;
    if (isErrorMessageDescriptor || typeof value === 'string') {
      const id = isErrorMessageDescriptor ? value.id : value;
      const defaultMessage = isErrorMessageDescriptor
        ? (value.defaultMessage as string)
        : (value as string);
      /**
       * The descriptor carries its own values (e.g. `{ min: 8 }`). They have to be forwarded,
       * otherwise a locale without the `.withField` variant falls back to a `defaultMessage`
       * that still contains `{min}` and react-intl renders the raw placeholder.
       * See strapi/strapi#19030.
       */
      const values = isErrorMessageDescriptor ? value.values : undefined;
      messages.push(
        formatMessage(
          {
            id: `${id}.withField`,
            defaultMessage,
          },
          { ...values, field: currentKey }
        )
      );
    } else {
      messages.push(
        ...formatErrorMessages(value as unknown as FormErrors, currentKey, formatMessage)
      );
    }
  });

  return messages;
};

interface EntryValidationTextProps {
  validationErrors?: FormErrors;
  status: string;
}

const EntryValidationText = ({ validationErrors, status }: EntryValidationTextProps) => {
  const { formatMessage } = useIntl();

  if (validationErrors) {
    const validationErrorsMessages = formatErrorMessages(validationErrors, '', formatMessage).join(
      ' '
    );

    return (
      <Flex gap={2}>
        <CrossCircle fill="danger600" />
        <Tooltip label={validationErrorsMessages}>
          <TypographyMaxWidth textColor="danger600" variant="omega" fontWeight="bold" ellipsis>
            {validationErrorsMessages}
          </TypographyMaxWidth>
        </Tooltip>
      </Flex>
    );
  }

  if (status === 'published') {
    return (
      <Flex gap={2}>
        <CheckCircle fill="success600" />
        <Typography textColor="success600" fontWeight="bold">
          {formatMessage({
            id: 'content-manager.bulk-publish.already-published',
            defaultMessage: 'Already Published',
          })}
        </Typography>
      </Flex>
    );
  }

  if (status === 'modified') {
    return (
      <Flex gap={2}>
        <ArrowsCounterClockwise fill="alternative600" />
        <Typography textColor="alternative600" fontWeight="bold">
          {formatMessage({
            id: 'content-manager.bulk-publish.modified',
            defaultMessage: 'Ready to publish changes',
          })}
        </Typography>
      </Flex>
    );
  }

  return (
    <Flex gap={2}>
      <CheckCircle fill="success600" />
      <Typography textColor="success600" fontWeight="bold">
        {formatMessage({
          id: 'app.utils.ready-to-publish',
          defaultMessage: 'Ready to publish',
        })}
      </Typography>
    </Flex>
  );
};

/* -------------------------------------------------------------------------------------------------
 * SelectedEntriesTableContent
 * -----------------------------------------------------------------------------------------------*/

interface SelectedEntriesTableContentProps {
  isPublishing?: boolean;
  rowsToDisplay?: TableRow[];
  entriesToPublish?: TableRow['documentId'][];
  validationErrors: Record<string, EntryValidationTextProps['validationErrors']>;
  model: UID.ContentType;
}

type BulkPublishTableHeader = Omit<InjectableBulkPublishHeader, 'label'> & { label: string };

const TABLE_HEADERS = [
  { name: 'documentId', label: 'documentId' },
  { name: 'name', label: 'name' },
  { name: 'status', label: 'status' },
  { name: 'publicationStatus', label: 'Publication status' },
] satisfies InjectableBulkPublishHeader[];

/**
 * The edit button column has no header cell, but the table counts it in its columns
 * (`aria-colcount`, keyboard navigation)
 */
const EDIT_COLUMN: BulkPublishTableHeader = { name: '__bulkPublishEdit', label: '' };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Runs `INJECT_COLUMN_IN_BULK_PUBLISH_TABLE` and keeps the headers the modal can render: a plugin
 * that returns something else falls back to the core headers, headers without a name are dropped
 * and a name used twice keeps its first header.
 */
const useBulkPublishHeaders = (model: UID.ContentType): BulkPublishTableHeader[] => {
  const { formatMessage } = useIntl();
  const runHookWaterfall = useStrapiApp('useBulkPublishHeaders', (state) => state.runHookWaterfall);

  const {
    list: {
      settings: { mainField },
    },
  } = useDocLayout();

  const shouldDisplayMainField =
    mainField != null && mainField !== 'id' && mainField !== 'documentId';

  return React.useMemo(() => {
    const coreHeaders = TABLE_HEADERS.filter(
      (head) => head.name !== 'name' || shouldDisplayMainField
    );

    const result: unknown = runHookWaterfall<InjectBulkPublishColumnsArgs>(
      HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE,
      { displayedHeaders: coreHeaders, model }
    );

    let displayedHeaders: unknown[] = coreHeaders;

    if (isRecord(result) && Array.isArray(result.displayedHeaders)) {
      displayedHeaders = result.displayedHeaders;
    } else {
      console.warn(
        `[content-manager] A plugin returned no \`displayedHeaders\` array from ${HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE}: the bulk publish modal shows its core columns.`
      );
    }

    const names = new Set<string>([EDIT_COLUMN.name]);
    const headers: BulkPublishTableHeader[] = [];

    for (const header of displayedHeaders) {
      if (!isRecord(header) || typeof header.name !== 'string' || names.has(header.name)) {
        continue;
      }

      names.add(header.name);

      const { label } = header;

      headers.push({
        ...(header as unknown as InjectableBulkPublishHeader),
        label:
          typeof label === 'string'
            ? label
            : isRecord(label) && typeof label.id === 'string'
              ? formatMessage(label as MessageDescriptor)
              : header.name,
      });
    }

    return [...headers, EDIT_COLUMN];
  }, [runHookWaterfall, shouldDisplayMainField, model, formatMessage]);
};

interface PluginCellProps {
  header: BulkPublishTableHeader;
  row: TableRow;
  meta: ListCellMeta;
}

/**
 * Renders a plugin's `cellFormatter` as its own component, so the hooks a formatter calls belong to
 * its cell and not to the table, whose rows change while the modal is open
 */
const PluginCell = ({ header, row, meta }: PluginCellProps) => (
  <>{header.cellFormatter?.(row, header, meta)}</>
);

const SelectedEntriesTableContent = ({
  isPublishing,
  rowsToDisplay = EMPTY_ROWS_TO_DISPLAY,
  entriesToPublish = EMPTY_ENTRIES_TO_PUBLISH,
  validationErrors = EMPTY_VALIDATION_ERRORS,
  model,
}: SelectedEntriesTableContentProps) => {
  const { pathname } = useLocation();
  const { formatMessage } = useIntl();
  const tableHeaders = useTable(
    'SelectedEntriesTableContent',
    (state) => state.headers
  ) as BulkPublishTableHeader[];
  const headers = tableHeaders.filter(({ name }) => name !== EDIT_COLUMN.name);
  const meta = React.useMemo<ListCellMeta>(
    () => ({ collectionType: COLLECTION_TYPES, model }),
    [model]
  );

  const {
    list: {
      settings: { mainField },
    },
  } = useDocLayout();

  const renderCoreCell = (name: string, row: TableRow) => {
    switch (name) {
      case 'documentId':
        return <Typography>{row.documentId}</Typography>;
      case 'name':
        return <Typography>{row[mainField as keyof TableRow]}</Typography>;
      case 'status':
        return <DocumentStatus status={row.status} maxWidth={'min-content'} />;
      case 'publicationStatus':
        return isPublishing && entriesToPublish.includes(row.documentId) ? (
          <Flex gap={2}>
            <Typography>
              {formatMessage({
                id: 'content-manager.success.record.publishing',
                defaultMessage: 'Publishing...',
              })}
            </Typography>
            <Loader small />
          </Flex>
        ) : (
          <EntryValidationText
            validationErrors={validationErrors[row.documentId]}
            status={row.status}
          />
        );
      default:
        return null;
    }
  };

  return (
    <Table.Content>
      <Table.Head>
        <Table.HeaderCheckboxCell />
        {headers.map(({ name, label }) => (
          <Table.HeaderCell key={name} name={name} label={label} />
        ))}
      </Table.Head>
      <Table.Loading />
      <Table.Body>
        {rowsToDisplay.map((row) => (
          <Table.Row key={row.id}>
            <Table.CheckboxCell id={row.id} />
            {headers.map((header) => (
              <Table.Cell key={header.name}>
                {typeof header.cellFormatter === 'function' ? (
                  <PluginCell header={header} row={row} meta={meta} />
                ) : (
                  renderCoreCell(header.name, row)
                )}
              </Table.Cell>
            ))}
            <Table.Cell>
              <Flex>
                <IconButton
                  tag={Link}
                  to={{
                    pathname: `${pathname}/${row.documentId}`,
                    search: row.locale && `?plugins[i18n][locale]=${row.locale}`,
                  }}
                  state={{ from: pathname }}
                  label={formatMessage({
                    id: 'content-manager.bulk-publish.edit',
                    defaultMessage: 'Edit',
                  })}
                  target="_blank"
                  marginLeft="auto"
                  variant="ghost"
                >
                  <Pencil width={'1.6rem'} height={'1.6rem'} />
                </IconButton>
              </Flex>
            </Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table.Content>
  );
};

/* -------------------------------------------------------------------------------------------------
 * PublicationStatusSummary
 * -----------------------------------------------------------------------------------------------*/

interface PublicationStatusSummaryProps {
  count: number;
  icon: React.ReactNode;
  message: string;
  textColor: string;
}

const PublicationStatusSummary = ({
  count,
  icon,
  message,
  textColor,
}: PublicationStatusSummaryProps) => {
  return (
    <Flex justifyContent="space-between" flex={1} gap={3}>
      <Flex gap={2}>
        {icon}
        <Typography textColor={textColor} fontWeight="bold">
          {message}
        </Typography>
      </Flex>
      <Typography fontWeight="bold">{count}</Typography>
    </Flex>
  );
};

/* -------------------------------------------------------------------------------------------------
 * PublicationStatusGrid
 * -----------------------------------------------------------------------------------------------*/

interface PublicationStatusGridProps {
  entriesReadyToPublishCount: number;
  entriesModifiedCount: number;
  entriesPublishedCount: number;
  entriesWithErrorsCount: number;
}

const PublicationStatusGrid = ({
  entriesReadyToPublishCount,
  entriesPublishedCount,
  entriesModifiedCount,
  entriesWithErrorsCount,
}: PublicationStatusGridProps) => {
  const { formatMessage } = useIntl();

  return (
    <Box hasRadius borderColor="neutral150">
      <TableComponent colCount={2} rowCount={2}>
        <Tbody>
          <Tr>
            <Td>
              <PublicationStatusSummary
                textColor="success600"
                count={entriesReadyToPublishCount}
                icon={<CheckCircle fill="success600" />}
                message={formatMessage({
                  id: 'app.utils.ready-to-publish',
                  defaultMessage: 'Ready to publish',
                })}
              />
            </Td>
            <Td>
              <PublicationStatusSummary
                textColor="success600"
                count={entriesPublishedCount}
                icon={<CheckCircle fill="success600" />}
                message={formatMessage({
                  id: 'app.utils.already-published',
                  defaultMessage: 'Already published',
                })}
              />
            </Td>
          </Tr>
          <Tr>
            <Td>
              <PublicationStatusSummary
                textColor="alternative600"
                count={entriesModifiedCount}
                icon={<ArrowsCounterClockwise fill="alternative600" />}
                message={formatMessage({
                  id: 'content-manager.bulk-publish.modified',
                  defaultMessage: 'Ready to publish changes',
                })}
              />
            </Td>
            <Td>
              <PublicationStatusSummary
                textColor="danger600"
                count={entriesWithErrorsCount}
                icon={<CrossCircle fill="danger600" />}
                message={formatMessage({
                  id: 'content-manager.bulk-publish.waiting-for-action',
                  defaultMessage: 'Waiting for action',
                })}
              />
            </Td>
          </Tr>
        </Tbody>
      </TableComponent>
    </Box>
  );
};

/* -------------------------------------------------------------------------------------------------
 * SelectedEntriesModalContent
 * -----------------------------------------------------------------------------------------------*/

interface TableRow extends Document {}

interface SelectedEntriesModalContentProps {
  listViewSelectedEntries: TableRow[];
  toggleModal: ConfirmDialogPublishAllProps['onToggleDialog'];
  setListViewSelectedDocuments: (documents: TableRow[]) => void;
  model: string;
}

const SelectedEntriesModalContent = ({
  listViewSelectedEntries,
  toggleModal,
  setListViewSelectedDocuments,
  model,
}: SelectedEntriesModalContentProps) => {
  const { formatMessage } = useIntl();
  const { schema, components } = useContentTypeSchema(model);
  const documentIds = listViewSelectedEntries.map(({ documentId }) => documentId);

  // We want to keep the selected entries order same as the list view
  const [{ query }] = useQueryParams<{ sort?: string; plugins?: ContentManagerQueryPlugins }>();
  const params = React.useMemo(() => buildValidParams(query), [query]);

  // Fetch via findOne (same as edit view) so we get the exact same data structure.
  // The list API returns a different structure that causes false validation errors.
  const {
    data: documents = [],
    isLoading,
    isFetching,
    refetch,
  } = useGetDocumentsForValidationQuery(
    {
      model,
      documentIds,
      locale: query.plugins?.i18n?.locale,
      sort: query.sort,
    },
    { skip: documentIds.length === 0 }
  );

  // Transform and validate like the edit view - transformDocument prepares data
  // for validation (relations, temp keys, etc.)
  const { rows, validationErrors } = React.useMemo(() => {
    if (documents.length > 0 && schema) {
      const validate = createYupSchema(schema.attributes, components, { status: 'published' });
      const transform = transformDocument(schema, components);
      const validationErrors: Record<TableRow['documentId'], FormErrors> = {};
      // Re-order documents to match the list view selection order, and restore the
      // correct status (draft fetch returns 'draft' even for 'modified' documents)
      const documentsMap = new Map(documents.map((doc: Document) => [doc.documentId, doc]));
      const listViewStatusMap = new Map(
        listViewSelectedEntries.map(({ documentId, status }) => [documentId, status])
      );
      const orderedDocuments = documentIds
        .map((id) => {
          const doc = documentsMap.get(id);
          if (!doc) return undefined;
          return { ...doc, status: listViewStatusMap.get(id) ?? doc.status } as Document;
        })
        .filter((doc): doc is Document => doc !== undefined);
      const rows = orderedDocuments.map((entry: Document) => {
        const transformed = transform(entry);
        try {
          validate.validateSync(transformed, { abortEarly: false });
          return entry;
        } catch (e) {
          if (e instanceof ValidationError) {
            validationErrors[entry.documentId] = getYupValidationErrors(e);
          }
          return entry;
        }
      });
      return { rows, validationErrors };
    }
    return { rows: [], validationErrors: {} };
  }, [components, documents, documentIds, listViewSelectedEntries, schema]);

  const [isDialogOpen, setIsDialogOpen] = React.useState(false);

  const { publishMany: bulkPublishAction, isLoading: isPublishing } = useDocumentActions();
  const [, { isLoading: isSubmittingForm }] = usePublishManyDocumentsMutation();

  const selectedRows = useTable('publishAction', (state) => state.selectedRows) as Document[];

  // Filter selected entries from the updated modal table rows
  const selectedEntries = rows.filter((entry) =>
    selectedRows.some((selectedEntry) => selectedEntry.documentId === entry.documentId)
  );

  const entriesToPublish = selectedEntries
    .filter((entry) => !validationErrors[entry.documentId])
    .map((entry) => entry.documentId);

  const selectedEntriesWithErrorsCount = selectedEntries.filter(
    ({ documentId }) => validationErrors[documentId]
  ).length;
  const selectedEntriesPublishedCount = selectedEntries.filter(
    ({ status }) => status === 'published'
  ).length;
  const selectedEntriesModifiedCount = selectedEntries.filter(
    ({ status, documentId }) => status === 'modified' && !validationErrors[documentId]
  ).length;
  const selectedEntriesWithNoErrorsCount =
    selectedEntries.length - selectedEntriesWithErrorsCount - selectedEntriesPublishedCount;

  const toggleDialog = () => setIsDialogOpen((prev) => !prev);

  const handleConfirmBulkPublish = async () => {
    toggleDialog();

    const res = await bulkPublishAction({ model: model, documentIds: entriesToPublish, params });
    if (!('error' in res)) {
      const unpublishedIds = new Set(
        rows
          .filter((row) => !entriesToPublish.includes(row.documentId))
          .map(({ documentId }) => documentId)
      );
      // Keep selection of the entries in list view that were not published. Select the list
      // view rows, not the documents fetched for validation, as the list selection holds list rows.
      setListViewSelectedDocuments(
        listViewSelectedEntries.filter(({ documentId }) => unpublishedIds.has(documentId))
      );
    }
  };

  return (
    <>
      <Modal.Body>
        <PublicationStatusGrid
          entriesReadyToPublishCount={
            selectedEntriesWithNoErrorsCount - selectedEntriesModifiedCount
          }
          entriesPublishedCount={selectedEntriesPublishedCount}
          entriesModifiedCount={selectedEntriesModifiedCount}
          entriesWithErrorsCount={selectedEntriesWithErrorsCount}
        />
        <Box marginTop={7}>
          <SelectedEntriesTableContent
            isPublishing={isSubmittingForm}
            rowsToDisplay={rows}
            entriesToPublish={entriesToPublish}
            validationErrors={validationErrors}
            // The list view's model, from the URL
            model={model as UID.ContentType}
          />
        </Box>
      </Modal.Body>
      <Modal.Footer>
        <Button onClick={toggleModal} variant="tertiary">
          {formatMessage({
            id: 'app.components.Button.cancel',
            defaultMessage: 'Cancel',
          })}
        </Button>
        <Flex gap={2}>
          <Button onClick={refetch} variant="tertiary" loading={isFetching}>
            {formatMessage({ id: 'app.utils.refresh', defaultMessage: 'Refresh' })}
          </Button>
          <Button
            onClick={toggleDialog}
            disabled={
              selectedEntries.length === 0 ||
              selectedEntries.length === selectedEntriesWithErrorsCount ||
              selectedEntriesPublishedCount === selectedEntries.length ||
              isLoading
            }
            loading={isPublishing || isSubmittingForm}
          >
            {formatMessage({ id: 'app.utils.publish', defaultMessage: 'Publish' })}
          </Button>
        </Flex>
      </Modal.Footer>
      <ConfirmDialogPublishAll
        isOpen={isDialogOpen}
        onToggleDialog={toggleDialog}
        isConfirmButtonLoading={isPublishing || isSubmittingForm}
        onConfirm={handleConfirmBulkPublish}
      />
    </>
  );
};

/* -------------------------------------------------------------------------------------------------
 * BulkPublishTableRoot
 * -----------------------------------------------------------------------------------------------*/

interface BulkPublishTableRootProps {
  children: React.ReactNode;
  documents: TableRow[];
  /** The list view's model, from the URL */
  model: UID.ContentType;
}

/**
 * The table of the modal, with the columns plugins add. `SelectedEntriesTableContent` reads them
 * from the table, so its column count includes them.
 */
const BulkPublishTableRoot = ({ children, documents, model }: BulkPublishTableRootProps) => {
  const headers = useBulkPublishHeaders(model);

  return (
    <Table.Root rows={documents} defaultSelectedRows={documents} headers={headers}>
      {children}
    </Table.Root>
  );
};

/* -------------------------------------------------------------------------------------------------
 * PublishAction
 * -----------------------------------------------------------------------------------------------*/

const PublishAction: BulkActionComponent = ({ documents, model }) => {
  const { formatMessage } = useIntl();
  // Publish button visibility
  const hasPublishPermission = useDocumentRBAC('unpublishAction', (state) => state.canPublish);
  const showPublishButton =
    hasPublishPermission && documents.some(({ status }) => status !== 'published');

  const setListViewSelectedDocuments = useTable('publishAction', (state) => state.selectRow);

  const refetchList = () => {
    contentManagerApi.util.invalidateTags([{ type: 'Document', id: `${model}_LIST` }]);
  };

  if (!showPublishButton) return null;

  return {
    actionType: 'publish',
    variant: 'tertiary',
    label: formatMessage({ id: 'app.utils.publish', defaultMessage: 'Publish' }),
    dialog: {
      type: 'modal',
      title: formatMessage({
        id: getTranslation('containers.ListPage.selectedEntriesModal.title'),
        defaultMessage: 'Publish entries',
      }),
      content: ({ onClose }) => {
        return (
          <BulkPublishTableRoot documents={documents} model={model as UID.ContentType}>
            <SelectedEntriesModalContent
              listViewSelectedEntries={documents}
              toggleModal={() => {
                onClose();
                refetchList();
              }}
              setListViewSelectedDocuments={setListViewSelectedDocuments}
              model={model}
            />
          </BulkPublishTableRoot>
        );
      },
      onClose: () => {
        refetchList();
      },
    },
  };
};

export { BulkPublishTableRoot, PublishAction, SelectedEntriesModalContent };
