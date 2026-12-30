import * as React from 'react';

import {
  Filters,
  Page,
  Pagination,
  useAPIErrorHandler,
  useNotification,
  useQueryParams,
  useRBAC,
  Layouts,
  GradientBadge,
  Table,
  useField,
  usePluginListHeaders,
  usePluginToolbarFilters,
  withEncodedUserParams,
  SettingsListToolbarFilters,
} from '@strapi/admin/strapi-admin';
import { useLicenseLimits } from '@strapi/admin/strapi-admin/ee';
import {
  Alert,
  Button,
  Flex,
  Main,
  MenuItem,
  SimpleMenu,
  SingleSelect,
  SingleSelectOption,
  Tooltip,
  Typography,
  Link,
} from '@strapi/design-system';
import { Plus, WarningCircle } from '@strapi/icons';
import { CircleHalfIcon, ClockCountdownIcon, MinusIcon } from '@strapi/icons/regular';
import { useIntl } from 'react-intl';
import { useNavigate, useLocation, NavLink } from 'react-router-dom';
import { styled } from 'styled-components';

import {
  DEFAULT_RELEASE_CONDITION,
  RELEASE_CONDITIONS,
  RELEASE_STATUSES,
} from '../../../shared/constants';
import { GetReleases } from '../../../shared/contracts/releases';
import { getMaximumReleases } from '../../../shared/license';
import { RelativeTime } from '../components/RelativeTime';
import { ReleaseDrawer, type ReleaseDrawerValues } from '../components/ReleaseDrawer';
import { ReleaseStatusBadge, STATUS_MESSAGES } from '../components/ReleaseStatusBadge';
import { ScheduleFilterInput } from '../components/ScheduleFilterInput';
import { CalendarBlank, PaperPlaneTilt } from '../components/ScheduleIcons';
import { HOOKS, PERMISSIONS } from '../constants';
import {
  useGetReleasesQuery,
  useGetReleaseSettingsQuery,
  GetReleasesQueryParams,
  useCreateReleaseMutation,
} from '../services/release';
import { isBaseQueryError } from '../utils/api';
import { splitScheduleFilterValue, toReleasesApiFilters } from '../utils/scheduleFilters';
import { getTimezoneOffset } from '../utils/time';

import type { ReleaseDataResponse } from '../../../shared/contracts/releases';
import type {
  PluginListHeader,
  unstable_InjectableSettingsListToolbarFilter as InjectableToolbarFilter,
} from '@strapi/admin/strapi-admin';
import type { MessageDescriptor } from 'react-intl';

type ReleaseRow = GetReleases.Response['data'][number];

// Stable defaults: a literal default prop is a new reference on every render
const EMPTY_RELEASES: ReleaseRow[] = [];
const EMPTY_OPTIONS: NonNullable<Filters.ValueInputProps['options']> = [];

/* -------------------------------------------------------------------------------------------------
 * ReleasesTable
 * -----------------------------------------------------------------------------------------------*/

const RELEASE_CONDITION_BADGES = {
  allow_partial: {
    icon: CircleHalfIcon,
    message: {
      id: 'content-releases.pages.Releases.release-condition.allow_partial',
      defaultMessage: 'Allow partial',
    },
  },
  all_or_nothing: {
    icon: ClockCountdownIcon,
    message: {
      id: 'content-releases.pages.Releases.release-condition.all_or_nothing',
      defaultMessage: 'All required',
    },
  },
} satisfies Record<
  ReleaseRow['releaseCondition'],
  { icon: React.ComponentType; message: MessageDescriptor }
>;

/**
 * Whether a release is behind us: it ran, even before its schedule, or its schedule passed. Only a
 * release still to come keeps the table's text colour: the others are grey, so the runs to come
 * stand out.
 */
const isReleasePast = (release: ReleaseRow) =>
  Boolean(release.releasedAt) ||
  (release.scheduledAt != null && new Date(release.scheduledAt).getTime() <= Date.now());

/**
 * The schedule reads as a relative time ("In 2 days", "3 days ago") then its date, on one line: the
 * status column already tells a run from a missed schedule. A calendar marks a run to come and a
 * paper plane one behind us: it ran, or its date passed.
 *
 * The date is the schedule, the one the sort and the "Scheduled for" filter use: a release
 * published by hand without one stays "Not scheduled", and one published by hand before it shows
 * the date alone until that date passes.
 */
const ScheduleCell = ({ release, isPast }: { release: ReleaseRow; isPast: boolean }) => {
  const { formatMessage, formatDate, formatTime } = useIntl();

  if (!release.scheduledAt) {
    return (
      <Flex gap={2} alignItems="center" color="neutral600">
        <MinusIcon width="1.6rem" height="1.6rem" aria-hidden />
        <Typography textColor="neutral600">
          {formatMessage({
            id: 'content-releases.pages.Releases.not-scheduled',
            defaultMessage: 'Not scheduled',
          })}
        </Typography>
      </Flex>
    );
  }

  const timeZone = release.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scheduledAt = new Date(release.scheduledAt);
  const absoluteTime = `${formatDate(scheduledAt, { day: 'numeric', month: 'short', year: 'numeric', timeZone })} • ${formatTime(scheduledAt, { timeZone, hourCycle: 'h23' })} ${getTimezoneOffset(timeZone, scheduledAt)}`;
  const Icon = isPast ? PaperPlaneTilt : CalendarBlank;
  const ranEarly = release.releasedAt != null && scheduledAt.getTime() > Date.now();

  return (
    <Flex gap={2} alignItems="center">
      <Flex color={isPast ? 'neutral600' : 'neutral800'}>
        <Icon width="1.6rem" height="1.6rem" aria-hidden />
      </Flex>
      <SentenceCase textColor={isPast ? 'neutral600' : 'neutral800'}>
        {ranEarly ? (
          absoluteTime
        ) : (
          <>
            {/* Browser-zone default title would contradict the release-zone text */}
            <RelativeTime timestamp={scheduledAt} title={absoluteTime} />
            {` • ${absoluteTime}`}
          </>
        )}
      </SentenceCase>
    </Flex>
  );
};

const ReleaseName = ({ release, isPast }: { release: ReleaseRow; isPast: boolean }) => {
  const textRef = React.useRef<HTMLSpanElement | null>(null);
  const [isTruncated, setIsTruncated] = React.useState(false);

  const checkTruncation = () => {
    const el = textRef.current;

    if (el) {
      setIsTruncated(el.scrollWidth > el.clientWidth);
    }
  };

  const attachRef = (el: HTMLSpanElement | null) => {
    textRef.current = el;

    if (el) {
      checkTruncation();
    }
  };

  return (
    <Tooltip label={isTruncated ? release.name : undefined}>
      <NameLink
        tag={NavLink}
        to={`${release.id}`}
        isExternal={false}
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
        onPointerEnter={checkTruncation}
        onFocus={checkTruncation}
      >
        <Typography ref={attachRef} textColor={isPast ? 'neutral600' : 'neutral800'} ellipsis>
          {release.name}
        </Typography>
      </NameLink>
    </Tooltip>
  );
};

// The link is inline-flex, so it grows with the name and the ellipsis never applies
const NameLink = styled(Link)`
  display: block;
  max-width: 100%;
`;

// "in 2 days" reads "In 2 days": `capitalize` would also write "Days"
const SentenceCase = styled(Typography)`
  display: inline-block;

  &::first-letter {
    text-transform: uppercase;
  }
`;

const EntriesCell = ({ release, isMuted }: { release: ReleaseRow; isMuted: boolean }) => {
  const { formatMessage } = useIntl();
  const isFrozen = Boolean(release.releasedAt);
  const { count, notReadyCount = 0 } = release.actions.meta;

  return (
    <Flex direction="column" alignItems="flex-start">
      <Typography textColor={isMuted ? 'neutral600' : 'neutral800'}>
        {formatMessage(
          {
            id: 'content-releases.pages.Releases.table.entries',
            defaultMessage: '{number, plural, one {# entry} other {# entries}}',
          },
          { number: count }
        )}
      </Typography>
      {!isFrozen && notReadyCount > 0 && (
        <Flex gap={1} color="warning600">
          <WarningCircle width="1.2rem" height="1.2rem" aria-hidden />
          <Typography variant="pi" textColor="warning600">
            {formatMessage(
              {
                id: 'content-releases.pages.Releases.table.entries-ready',
                defaultMessage: '{ready} of {total} ready',
              },
              { ready: count - notReadyCount, total: count }
            )}
          </Typography>
        </Flex>
      )}
    </Flex>
  );
};

const ReleaseConditionBadge = ({
  releaseCondition,
  isMuted = false,
}: {
  releaseCondition: ReleaseRow['releaseCondition'];
  isMuted?: boolean;
}) => {
  const { formatMessage } = useIntl();
  const { icon: Icon, message } = RELEASE_CONDITION_BADGES[releaseCondition];

  return (
    <Flex gap={2} color={isMuted ? 'neutral600' : 'neutral800'}>
      <Icon width="1.6rem" height="1.6rem" aria-hidden />
      <Typography textColor={isMuted ? 'neutral600' : 'neutral800'}>
        {formatMessage(message)}
      </Typography>
    </Flex>
  );
};

/* -------------------------------------------------------------------------------------------------
 * ReleasesFilters
 * -----------------------------------------------------------------------------------------------*/

/**
 * The value input of the status and release mode filters. The default enumeration input would
 * offer an empty "Choose here" option, but these fields always have a value. Being a custom
 * input with options, its tag also shows the option's label rather than the stored value.
 */
const OptionFilterInput = ({
  name,
  options = EMPTY_OPTIONS,
  ...props
}: Filters.ValueInputProps) => {
  const field = useField<string>(name);

  return (
    <SingleSelect
      aria-label={props['aria-label']}
      value={field.value}
      onChange={(value) => field.onChange(name, String(value))}
    >
      {options.map((option) =>
        typeof option === 'string' ? (
          <SingleSelectOption key={option} value={option}>
            {option}
          </SingleSelectOption>
        ) : (
          <SingleSelectOption key={option.value} value={option.value}>
            {option.label ?? option.value}
          </SingleSelectOption>
        )
      )}
    </SingleSelect>
  );
};

const useReleasesFilterOptions = (): Filters.Filter[] => {
  const { formatMessage, formatDate } = useIntl();

  return React.useMemo(() => {
    // A date alone matches the day, a date and time the minute: the tag says which
    const formatScheduleValue = (value: string) => {
      const { date, time } = splitScheduleFilterValue(value);
      if (!date) {
        return value;
      }

      return time
        ? formatDate(new Date(value), { dateStyle: 'medium', timeStyle: 'short' })
        : formatDate(date, { dateStyle: 'medium' });
    };

    // Status and release mode are always set: only "is" and "is not" make sense
    const enumerationOperators = [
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
    ];

    return [
      {
        name: 'status',
        label: formatMessage({
          id: 'content-releases.pages.Releases.filters.status',
          defaultMessage: 'Status',
        }),
        type: 'enumeration',
        input: OptionFilterInput,
        operators: enumerationOperators,
        options: RELEASE_STATUSES.map((status) => ({
          label: formatMessage(STATUS_MESSAGES[status]),
          value: status,
        })),
      },
      {
        name: 'releaseCondition',
        label: formatMessage({
          id: 'content-releases.pages.Releases.filters.release-mode',
          defaultMessage: 'Release mode',
        }),
        type: 'enumeration',
        input: OptionFilterInput,
        operators: enumerationOperators,
        options: RELEASE_CONDITIONS.map((releaseCondition) => ({
          label: formatMessage(RELEASE_CONDITION_BADGES[releaseCondition].message),
          value: releaseCondition,
        })),
      },
      {
        // "Not scheduled" is "is null"
        name: 'scheduledAt',
        label: formatMessage({
          id: 'content-releases.pages.Releases.filters.scheduled-for',
          defaultMessage: 'Scheduled for',
        }),
        type: 'datetime',
        input: ScheduleFilterInput,
        formatValue: formatScheduleValue,
      },
      {
        // "Not released yet" is "is null"
        name: 'releasedAt',
        label: formatMessage({
          id: 'content-releases.pages.Releases.filters.released-on',
          defaultMessage: 'Released on',
        }),
        type: 'datetime',
        input: ScheduleFilterInput,
        formatValue: formatScheduleValue,
      },
    ];
  }, [formatMessage, formatDate]);
};

/* -------------------------------------------------------------------------------------------------
 * ReleasesSort
 * -----------------------------------------------------------------------------------------------*/

const DEFAULT_SORT = 'scheduledAt:desc';
// The first of the admin's page sizes
const DEFAULT_PAGE_SIZE = 10;

// The API lists unscheduled releases first in either schedule order
const SORT_OPTIONS = [
  {
    value: 'scheduledAt:asc',
    message: {
      id: 'content-releases.pages.Releases.sort.scheduled-at-asc',
      defaultMessage: 'Scheduled date (earliest first)',
    },
  },
  {
    value: 'scheduledAt:desc',
    message: {
      id: 'content-releases.pages.Releases.sort.scheduled-at-desc',
      defaultMessage: 'Scheduled date (latest first)',
    },
  },
  {
    value: 'updatedAt:desc',
    message: {
      id: 'content-releases.pages.Releases.sort.updated-at-desc',
      defaultMessage: 'Most recent updates',
    },
  },
  {
    value: 'updatedAt:asc',
    message: {
      id: 'content-releases.pages.Releases.sort.updated-at-asc',
      defaultMessage: 'Oldest updates',
    },
  },
  {
    value: 'createdAt:desc',
    message: {
      id: 'content-releases.pages.Releases.sort.created-at-desc',
      defaultMessage: 'Most recently created',
    },
  },
  {
    value: 'name:asc',
    message: {
      id: 'content-releases.pages.Releases.sort.name-asc',
      defaultMessage: 'Name (A to Z)',
    },
  },
  {
    value: 'name:desc',
    message: {
      id: 'content-releases.pages.Releases.sort.name-desc',
      defaultMessage: 'Name (Z to A)',
    },
  },
] satisfies Array<{ value: string; message: MessageDescriptor }>;

interface ReleasesSortProps {
  value: string;
  onChange: (sort: string) => void;
}

const ReleasesSort = ({ value, onChange }: ReleasesSortProps) => {
  const { formatMessage } = useIntl();
  const selected = SORT_OPTIONS.find((option) => option.value === value);

  return (
    <SimpleMenu
      popoverPlacement="bottom-end"
      label={
        // A sort typed in the URL still applies, it just has no label
        selected
          ? formatMessage(
              {
                id: 'content-releases.pages.Releases.sort.label',
                defaultMessage: 'Sort: {sort}',
              },
              { sort: formatMessage(selected.message) }
            )
          : formatMessage({
              id: 'content-releases.pages.Releases.sort.placeholder',
              defaultMessage: 'Sort',
            })
      }
    >
      {SORT_OPTIONS.map((option) => (
        <MenuItem key={option.value} onSelect={() => onChange(option.value)}>
          {formatMessage(option.message)}
        </MenuItem>
      ))}
    </SimpleMenu>
  );
};

/* -------------------------------------------------------------------------------------------------
 * ReleasesTable
 * -----------------------------------------------------------------------------------------------*/

interface ReleasesTableProps {
  releases?: GetReleases.Response['data'];
  isLoading?: boolean;
  hasFilters?: boolean;
  onClearFilters?: () => void;
}

/**
 * A header of the releases list. A header a plugin adds renders its cells with `cellFormatter`,
 * which gets the release
 */
type ReleasesTableHeader = PluginListHeader<ReleaseDataResponse>;

/** Arguments of the `INJECT_COLUMN_IN_RELEASES_TABLE` hook */
interface InjectReleasesColumnsArgs {
  displayedHeaders: ReleasesTableHeader[];
}

/** Arguments of the `INJECT_IN_RELEASES_FILTERS` hook */
interface InjectReleasesFiltersArgs {
  displayedFilters: InjectableToolbarFilter[];
}

const RELEASES_TABLE_HEADERS: ReleasesTableHeader[] = [
  {
    name: 'name',
    label: { id: 'content-releases.pages.Releases.table.header.name', defaultMessage: 'name' },
  },
  {
    name: 'status',
    label: { id: 'content-releases.pages.Releases.table.header.status', defaultMessage: 'status' },
  },
  {
    name: 'schedule',
    label: {
      id: 'content-releases.pages.Releases.table.header.schedule',
      defaultMessage: 'schedule',
    },
  },
  {
    name: 'entries',
    label: {
      id: 'content-releases.pages.Releases.table.header.entries',
      defaultMessage: 'entries',
    },
  },
  {
    name: 'releaseCondition',
    label: {
      id: 'content-releases.pages.Releases.table.header.release-mode',
      defaultMessage: 'release mode',
    },
  },
];

// A click on a link or a control in a plugin cell does its own thing, not open the release
const CONTROL_SELECTOR =
  'a, button, input, select, textarea, label, [role="button"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="combobox"]';

// A click in a menu, popover or dialog that a plugin cell opens in a portal bubbles to the row
// through React, though it isn't in the row. Like the Media Library rows, the row ignores it
// rather than stopping it, so the click still reaches the document, where the menu listens.
const isClickFromWithin = (event: React.MouseEvent<HTMLElement>) =>
  event.target instanceof Node && event.currentTarget.contains(event.target);

const stopControlClicks = (event: React.MouseEvent<HTMLElement>) => {
  const control = (event.target as Element).closest(CONTROL_SELECTOR);

  if (control && event.currentTarget.contains(control)) {
    event.stopPropagation();
  }
};

const ReleasesTable = ({
  releases = EMPTY_RELEASES,
  isLoading = false,
  hasFilters = false,
  onClearFilters,
}: ReleasesTableProps) => {
  const { formatMessage } = useIntl();
  const navigate = useNavigate();

  const headers = usePluginListHeaders<ReleaseDataResponse>(
    HOOKS.INJECT_COLUMN_IN_RELEASES_TABLE,
    RELEASES_TABLE_HEADERS,
    { first: 'name' }
  );

  return (
    <Table.Root rows={releases} headers={headers} isLoading={isLoading}>
      <Table.Content>
        <Table.Head>
          {headers.map(({ label, name }) => (
            <Table.HeaderCell key={name} label={label} name={name} />
          ))}
        </Table.Head>
        {hasFilters ? (
          <Table.Empty
            content={formatMessage({
              id: 'content-releases.pages.Releases.filters.empty',
              defaultMessage: 'No releases match these filters',
            })}
            action={
              <Button variant="secondary" onClick={onClearFilters}>
                {formatMessage({
                  id: 'content-releases.pages.Releases.filters.clear',
                  defaultMessage: 'Clear filters',
                })}
              </Button>
            }
          />
        ) : (
          <Table.Empty
            content={formatMessage({
              id: 'content-releases.page.Releases.tab.emptyEntries',
              defaultMessage: 'No releases',
            })}
          />
        )}
        <Table.Loading />
        <Table.Body>
          {releases.map((release) => {
            // Once per row, so every cell reads the same instant
            const isPast = isReleasePast(release);

            return (
              <Table.Row
                key={release.id}
                cursor="pointer"
                onClick={(event) => {
                  if (isClickFromWithin(event)) {
                    navigate(`${release.id}`);
                  }
                }}
              >
                {headers.map(({ name, cellFormatter }) => {
                  switch (name) {
                    case 'name':
                      return (
                        <Table.Cell key={name} width="30%" maxWidth="30rem">
                          <ReleaseName release={release} isPast={isPast} />
                        </Table.Cell>
                      );
                    case 'status':
                      return (
                        <Table.Cell key={name}>
                          <ReleaseStatusBadge status={release.status} />
                        </Table.Cell>
                      );
                    case 'schedule':
                      return (
                        <Table.Cell key={name}>
                          <ScheduleCell release={release} isPast={isPast} />
                        </Table.Cell>
                      );
                    case 'entries':
                      return (
                        <Table.Cell key={name}>
                          <EntriesCell release={release} isMuted={isPast} />
                        </Table.Cell>
                      );
                    case 'releaseCondition':
                      return (
                        <Table.Cell key={name}>
                          <ReleaseConditionBadge
                            releaseCondition={release.releaseCondition}
                            isMuted={isPast}
                          />
                        </Table.Cell>
                      );
                    default:
                      return (
                        <Table.Cell key={name} onClick={stopControlClicks}>
                          {cellFormatter?.(release)}
                        </Table.Cell>
                      );
                  }
                })}
              </Table.Row>
            );
          })}
        </Table.Body>
      </Table.Content>
    </Table.Root>
  );
};

/* -------------------------------------------------------------------------------------------------
 * ReleasesPage
 * -----------------------------------------------------------------------------------------------*/

const StyledAlert = styled(Alert)`
  button {
    display: none;
  }
  p + div {
    margin-left: auto;
  }
`;

const ReleasesPage = () => {
  const location = useLocation();
  const [isCreateDrawerOpen, setIsCreateDrawerOpen] = React.useState(false);
  const { toggleNotification } = useNotification();
  const { formatMessage } = useIntl();
  const navigate = useNavigate();
  const { _unstableFormatAPIError: formatAPIError } = useAPIErrorHandler();
  const [{ query }, setQuery] = useQueryParams<GetReleasesQueryParams & Filters.Query>();
  // Only the filters the page controls: old links can still carry the filters of the removed tabs
  const { page, pageSize = DEFAULT_PAGE_SIZE, sort = DEFAULT_SORT } = query;
  // A hand-edited URL can make `$and` a string or an object
  const appliedFilters = Array.isArray(query.filters?.$and) ? query.filters.$and : [];
  const { toolbarFilters, plugins } = usePluginToolbarFilters(HOOKS.INJECT_IN_RELEASES_FILTERS);
  const hasFilters = appliedFilters.length > 0 || plugins !== undefined;
  const response = useGetReleasesQuery({
    page,
    pageSize,
    sort,
    filters: appliedFilters.length > 0 ? { $and: toReleasesApiFilters(appliedFilters) } : undefined,
    plugins,
  });
  const filterOptions = useReleasesFilterOptions();
  const { data: settings, isLoading: isLoadingSettings } = useGetReleaseSettingsQuery();
  const [createRelease, { isLoading: isSubmittingForm }] = useCreateReleaseMutation();
  const { getFeature } = useLicenseLimits();
  const maximumReleases = getMaximumReleases(getFeature('cms-content-releases')?.maximumReleases);
  const {
    allowedActions: { canCreate },
  } = useRBAC(Object.values(PERMISSIONS).flat());

  const { isLoading: isLoadingReleases, isFetching, isError } = response;
  // `currentData` is cleared while another page loads; the last result keeps the header steady
  const meta = response.data?.meta;

  // Check if we have some errors and show a notification to the user to explain the error
  React.useEffect(() => {
    if (location?.state?.errors) {
      toggleNotification({
        type: 'danger',
        title: formatMessage({
          id: 'content-releases.pages.Releases.notification.error.title',
          defaultMessage: 'Your request could not be processed.',
        }),
        message: formatMessage({
          id: 'content-releases.pages.Releases.notification.error.message',
          defaultMessage: 'Please try again or open another release.',
        }),
      });
      navigate('', { replace: true, state: null });
    }
  }, [formatMessage, location?.state?.errors, navigate, toggleNotification]);

  const changeSort = (nextSort: string) => {
    // The applied filters stay: their values are written back to the URL encoded
    setQuery(withEncodedUserParams(query, { sort: nextSort, page: 1 }));
  };

  const clearFilters = () => {
    // The toolbar filters too: "Clear all" and the empty state's "Clear filters" clear every filter
    setQuery({ filters: undefined, plugins: undefined, page: 1 });
  };

  const toggleCreateDrawer = () => {
    setIsCreateDrawerOpen((prev) => !prev);
  };

  if (isLoadingReleases || isLoadingSettings) {
    return <Page.Loading />;
  }

  const totalPendingReleases = meta?.pendingReleasesCount ?? 0;
  const hasReachedMaximumPendingReleases = totalPendingReleases >= maximumReleases;

  const handleAddRelease = async (values: ReleaseDrawerValues) => {
    const response = await createRelease(values);
    if ('data' in response) {
      // When the response returns an object with 'data', handle success
      toggleNotification({
        type: 'success',
        message: formatMessage({
          id: 'content-releases.modal.release-created-notification-success',
          defaultMessage: 'Release created.',
        }),
      });

      navigate(response.data.data.id.toString());
    } else if (isBaseQueryError(response.error)) {
      // The API's error, e.g. a pending release already has this name
      toggleNotification({
        type: 'danger',
        message: formatAPIError(response.error),
      });

      return response.error;
    } else {
      // Otherwise, the response returns an object with 'error', handle a generic error
      toggleNotification({
        type: 'danger',
        message: formatMessage({ id: 'notification.error', defaultMessage: 'An error occurred' }),
      });
    }
  };

  return (
    <Layouts.Root>
      <Main aria-busy={isLoadingReleases || isLoadingSettings}>
        <Layouts.Header
          title={formatMessage({
            id: 'content-releases.pages.Releases.title',
            defaultMessage: 'Releases',
          })}
          secondaryAction={
            <GradientBadge
              label={formatMessage({
                id: 'components.premiumFeature.title',
                defaultMessage: 'Premium feature',
              })}
            />
          }
          subtitle={
            // The count would read "0 releases" next to the error
            !isError && meta
              ? formatMessage(
                  {
                    id: 'content-releases.pages.Releases.header-subtitle.count',
                    defaultMessage: '{number, plural, one {# release} other {# releases}}',
                  },
                  { number: meta.pagination?.total ?? 0 }
                )
              : undefined
          }
          primaryAction={
            canCreate ? (
              <Button
                startIcon={<Plus />}
                onClick={toggleCreateDrawer}
                disabled={hasReachedMaximumPendingReleases}
                fullWidth
              >
                {formatMessage({
                  id: 'content-releases.header.actions.add-release',
                  defaultMessage: 'New release',
                })}
              </Button>
            ) : null
          }
        />
        <Filters.Root options={filterOptions}>
          <Layouts.Action
            startActions={
              <>
                <Filters.Trigger />
                <Filters.List />
                {hasFilters && (
                  <Button variant="ghost" size="S" onClick={clearFilters}>
                    {formatMessage({
                      id: 'content-releases.pages.Releases.filters.clear-all',
                      defaultMessage: 'Clear all',
                    })}
                  </Button>
                )}
              </>
            }
            endActions={
              <>
                {toolbarFilters.length > 0 && (
                  // Mobile: a row of its own. Wider: right before Sort
                  <div className="basis-full md:basis-auto">
                    <SettingsListToolbarFilters filters={toolbarFilters} />
                  </div>
                )}
                <ReleasesSort value={String(sort)} onChange={changeSort} />
              </>
            }
          />
          <Filters.Popover />
        </Filters.Root>
        <Layouts.Content>
          <>
            {hasReachedMaximumPendingReleases && (
              <StyledAlert
                marginBottom={6}
                action={
                  <Link href="https://strapi.io/pricing-cloud" isExternal>
                    {formatMessage({
                      id: 'content-releases.pages.Releases.max-limit-reached.action',
                      defaultMessage: 'Explore plans',
                    })}
                  </Link>
                }
                title={formatMessage(
                  {
                    id: 'content-releases.pages.Releases.max-limit-reached.title',
                    defaultMessage:
                      'You have reached the {number} pending {number, plural, one {release} other {releases}} limit.',
                  },
                  { number: maximumReleases }
                )}
                onClose={() => {}}
                closeLabel=""
              >
                {formatMessage({
                  id: 'content-releases.pages.Releases.max-limit-reached.message',
                  defaultMessage: 'Upgrade to manage an unlimited number of releases.',
                })}
              </StyledAlert>
            )}
            {isError ? (
              <Page.Error />
            ) : (
              <Flex direction="column" alignItems="stretch" gap={4}>
                <ReleasesTable
                  releases={response.currentData?.data}
                  // Background refetches keep `currentData`: only blank the table while it's missing
                  isLoading={isFetching && !response.currentData}
                  hasFilters={hasFilters}
                  onClearFilters={clearFilters}
                />
                <Pagination.Root {...meta?.pagination} defaultPageSize={meta?.pagination?.pageSize}>
                  <Pagination.PageSize />
                  <Pagination.Links />
                </Pagination.Root>
              </Flex>
            )}
          </>
        </Layouts.Content>
        <ReleaseDrawer
          open={isCreateDrawerOpen}
          onClose={toggleCreateDrawer}
          onSubmit={handleAddRelease}
          title={formatMessage({
            id: 'content-releases.release-drawer.create.title',
            defaultMessage: 'New release',
          })}
          submitLabel={formatMessage({
            id: 'content-releases.release-drawer.form.submit.create',
            defaultMessage: 'Create release',
          })}
          isSubmitting={isSubmittingForm}
          initialValues={{
            name: '',
            isScheduled: true,
            scheduledAt: null,
            timezone: null,
            releaseCondition: DEFAULT_RELEASE_CONDITION,
          }}
          defaultTimezone={settings?.data.defaultTimezone}
        />
      </Main>
    </Layouts.Root>
  );
};

export { ReleasesPage };
export type { InjectReleasesColumnsArgs, InjectReleasesFiltersArgs, ReleasesTableHeader };
