import * as React from 'react';

import {
  Filters,
  useField,
  useAuth,
  useTracking,
  useQueryParams,
  useAdminUsers,
  useStrapiApp,
} from '@strapi/admin/strapi-admin';
import { Combobox, ComboboxOption, useCollator } from '@strapi/design-system';
import { type MessageDescriptor, useIntl } from 'react-intl';

import { CREATOR_FIELDS } from '../../../constants/attributes';
import { HOOKS } from '../../../constants/hooks';
import { useContentTypeSchema } from '../../../hooks/useContentTypeSchema';
import { useDebounce } from '../../../hooks/useDebounce';
import { Schema } from '../../../hooks/useDocument';
import { getMainField } from '../../../utils/attributes';
import { getTranslation } from '../../../utils/translations';
import { getDisplayName } from '../../../utils/users';

import type { InjectableListViewFilter } from '../../../constants/hooks';
import type { ListLayout } from '../../../hooks/useDocumentLayout';

const { INJECT_LIST_VIEW_FILTERS } = HOOKS;

/**
 * If new attributes are added, this list needs to be updated.
 */
const NOT_ALLOWED_FILTERS = new Set([
  'json',
  'component',
  'media',
  'richtext',
  'dynamiczone',
  'password',
  'blocks',
  'vector',
]);
const DEFAULT_ALLOWED_FILTERS = ['createdAt', 'updatedAt'];
const USER_FILTER_ATTRIBUTES = new Set([...CREATOR_FIELDS, 'strapi_assignee']);

/* -------------------------------------------------------------------------------------------------
 * Filters
 * -----------------------------------------------------------------------------------------------*/
interface FiltersProps {
  disabled?: boolean;
  schema: Schema;
  /**
   * From `useListViewFilterOptions`. The list page computes them once: its API query reads them
   * too (`toApiFilters`).
   */
  options: Filters.Filter[];
  children: React.ReactNode;
}

const NO_ATTRIBUTES: Schema['attributes'] = {};

/**
 * The filters of the list view. The API query reads them too (`toApiFilters`): a filter can take
 * a value the API doesn't read as it is.
 */
const useListViewFilterOptions = (schema: Schema | undefined, layout: ListLayout) => {
  const attributes = schema?.attributes ?? NO_ATTRIBUTES;
  const model = schema?.uid;
  const options = schema?.options;
  const { formatMessage, locale } = useIntl();
  const allPermissions = useAuth('FiltersImpl', (state) => state.permissions);
  const [{ query }] = useQueryParams<Filters.Query>();
  const { schemas } = useContentTypeSchema();
  const runHookWaterfall = useStrapiApp('FiltersImpl', ({ runHookWaterfall }) => runHookWaterfall);

  const canReadAdminUsers = React.useMemo(
    () =>
      allPermissions.filter(
        (permission) => permission.action === 'admin::users.read' && permission.subject === null
      ).length > 0,
    [allPermissions]
  );

  const selectedUserIds = (query?.filters?.$and ?? []).reduce<string[]>((acc, filter) => {
    const [key, value] = Object.entries(filter)[0];
    if (typeof value.id !== 'object') {
      return acc;
    }

    const id = value.id.$eq || value.id.$ne;

    // Check if the attribute is a relation to admin::user
    const attribute = attributes[key];
    const isAdminUserRelation =
      attribute?.type === 'relation' && 'target' in attribute && attribute.target === 'admin::user';

    if (id && (isAdminUserRelation || USER_FILTER_ATTRIBUTES.has(key)) && !acc.includes(id)) {
      acc.push(id);
    }

    return acc;
  }, []);

  const { data: userData } = useAdminUsers(
    { filters: { id: { $in: selectedUserIds } } },
    {
      // fetch the list of admin users only if the filter contains users and the
      // current user has permissions to display users
      skip: selectedUserIds.length === 0 || !canReadAdminUsers,
    }
  );

  const { users = [] } = userData ?? {};

  const formatter = useCollator(locale, {
    sensitivity: 'base',
  });

  const displayedFilters = React.useMemo(() => {
    // An absent read permission for this model yields no filterable fields.
    // The empty object lets the defaults below apply instead of throwing.
    const { properties: { fields = [] } = { fields: [] } } =
      allPermissions.find(
        (permission) =>
          permission.action === 'plugin::content-manager.explorer.read' &&
          permission.subject === model
      ) ?? {};

    const allowedFields = fields.filter((field) => {
      const attribute = attributes[field] ?? {};

      return attribute.type && !NOT_ALLOWED_FILTERS.has(attribute.type);
    });

    const baseFilters = [
      'id',
      'documentId',
      ...allowedFields,
      ...DEFAULT_ALLOWED_FILTERS,
      ...(canReadAdminUsers ? CREATOR_FIELDS : []),
      ...(options?.draftAndPublish === true ? ['__status'] : []),
    ]
      .map((name) => {
        if (name === '__status') {
          return {
            name: '__status',
            type: 'enumeration',
            label: formatMessage({
              id: getTranslation('containers.list.filters.status'),
              defaultMessage: 'Status',
            }),
            operators: [
              {
                label: formatMessage({
                  id: 'components.FilterOptions.FILTER_TYPES.$eq',
                  defaultMessage: 'is',
                }),
                value: '$eq',
              },
            ],
            options: [
              {
                label: formatMessage({
                  id: getTranslation('containers.List.statusFilter.draft'),
                  defaultMessage: 'Draft (never published)',
                }),
                value: 'draft',
              },
              {
                label: formatMessage({
                  id: getTranslation('containers.List.statusFilter.published'),
                  defaultMessage: 'Published (all)',
                }),
                value: 'published',
              },
              {
                label: formatMessage({
                  id: getTranslation('containers.List.statusFilter.publishedModified'),
                  defaultMessage: 'Published (modified)',
                }),
                value: 'published-modified',
              },
              {
                label: formatMessage({
                  id: getTranslation('containers.List.statusFilter.publishedUnmodified'),
                  defaultMessage: 'Published (unmodified)',
                }),
                value: 'published-unmodified',
              },
            ],
          } satisfies Filters.Filter;
        }

        const attribute = attributes[name];

        if (!attribute || NOT_ALLOWED_FILTERS.has(attribute.type)) {
          return null;
        }

        const fieldMetadata = layout.metadatas?.[name];
        if (!fieldMetadata) {
          return null;
        }

        const { mainField: mainFieldName = '', label } = fieldMetadata;

        let filter: Filters.Filter = {
          name,
          label: label ?? '',
          mainField: getMainField(attribute, mainFieldName, { schemas, components: {} }),
          type: attribute.type as Filters.Filter['type'],
        };

        if (
          attribute.type === 'relation' &&
          'target' in attribute &&
          attribute.target === 'admin::user'
        ) {
          filter = {
            ...filter,
            input: AdminUsersFilter,
            options: users.map((user) => ({
              label: getDisplayName(user),
              value: user.id.toString(),
            })),
            operators: [
              {
                label: formatMessage({
                  id: 'components.FilterOptions.FILTER_TYPES.$eq',
                  defaultMessage: 'is',
                }),
                value: '$eq',
              },
              {
                label: formatMessage({
                  id: 'components.FilterOptions.FILTER_TYPES.$ne',
                  defaultMessage: 'is not',
                }),
                value: '$ne',
              },
            ],
            mainField: {
              name: 'id',
              type: 'integer',
            },
          };
        }

        if (attribute.type === 'enumeration') {
          filter = {
            ...filter,
            options: attribute.enum.map((value) => ({
              label: formatMessage({ id: value, defaultMessage: value }),
              value,
            })),
          };
        }

        return filter;
      })
      .filter(Boolean) as Filters.Filter[];

    // Let plugins inject their own filters.
    // `layout.options` is a merge of schema/pluginOptions/contentType options —
    // mirrors the column-injection hook contract.
    const { displayedFilters: extendedFilters } = runHookWaterfall(INJECT_LIST_VIEW_FILTERS, {
      displayedFilters: baseFilters as InjectableListViewFilter[],
      layout,
    });

    const resolveLabel = (label: string | MessageDescriptor): string =>
      typeof label === 'string' ? label : formatMessage(label);

    const userOptions = users.map((user) => ({
      label: getDisplayName(user),
      value: user.id.toString(),
    }));

    const formatted = extendedFilters.map<Filters.Filter>((filter) => {
      const next: Filters.Filter = {
        ...filter,
        label: resolveLabel(filter.label),
        operators: filter.operators?.map((op) => ({ ...op, label: resolveLabel(op.label) })),
      };

      // User-typed filters need user options so the chip can render the display name instead of the id.
      if (USER_FILTER_ATTRIBUTES.has(filter.name) && !next.options?.length) {
        next.options = userOptions;
      }

      return next;
    });

    return formatted.toSorted((a, b) => formatter.compare(a.label, b.label));
  }, [
    allPermissions,
    canReadAdminUsers,
    model,
    attributes,
    schemas,
    layout,
    users,
    formatMessage,
    formatter,
    options?.draftAndPublish,
    runHookWaterfall,
  ]);

  return displayedFilters;
};

const Root = ({ disabled, schema, options, children }: FiltersProps) => {
  const { trackUsage } = useTracking();

  const onOpenChange = (isOpen: boolean) => {
    if (isOpen) {
      trackUsage('willFilterEntries');
    }
  };

  const handleFilterChange: Filters.Props['onChange'] = (data) => {
    const attribute = schema.attributes[data.name];

    if (attribute) {
      trackUsage('didFilterEntries', {
        useRelation: attribute.type === 'relation',
      });
    }
  };

  return (
    <Filters.Root
      disabled={disabled}
      options={options}
      onOpenChange={onOpenChange}
      onChange={handleFilterChange}
    >
      {children}
    </Filters.Root>
  );
};

/* -------------------------------------------------------------------------------------------------
 * AdminUsersFilter
 * -----------------------------------------------------------------------------------------------*/

const AdminUsersFilter = ({ name }: Filters.ValueInputProps) => {
  const [pageSize, setPageSize] = React.useState(10);
  const [search, setSearch] = React.useState('');
  const { formatMessage } = useIntl();

  const debouncedSearch = useDebounce(search, 300);

  const { data, isLoading } = useAdminUsers({
    pageSize,
    _q: debouncedSearch,
  });
  const field = useField<string>(name);

  const handleOpenChange = (isOpen?: boolean) => {
    if (!isOpen) {
      setPageSize(10);
    }
  };

  const { users = [], pagination } = data ?? {};
  const { pageCount = 1, page = 1 } = pagination ?? {};

  return (
    <Combobox
      value={field.value}
      aria-label={formatMessage({
        id: 'content-manager.components.Filters.usersSelect.label',
        defaultMessage: 'Search and select a user to filter',
      })}
      onOpenChange={handleOpenChange}
      onChange={(value) => field.onChange(name, value)}
      loading={isLoading}
      onLoadMore={() => setPageSize(pageSize + 10)}
      hasMoreItems={page < pageCount}
      onInputChange={(e: React.ChangeEvent<HTMLInputElement>) => {
        setSearch(e.currentTarget.value);
      }}
    >
      {users.map((user) => {
        return (
          <ComboboxOption key={user.id} value={user.id.toString()}>
            {getDisplayName(user)}
          </ComboboxOption>
        );
      })}
    </Combobox>
  );
};

const listViewFilters = {
  Root,
  Trigger: Filters.Trigger,
  Popover: Filters.Popover,
  List: Filters.List,
};

export { listViewFilters, useListViewFilterOptions };
export type { FiltersProps };
