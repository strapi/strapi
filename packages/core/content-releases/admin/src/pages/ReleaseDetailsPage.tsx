import * as React from 'react';

import {
  Page,
  Pagination,
  Table,
  BackButton,
  ConfirmDialog,
  useAPIErrorHandler,
  useNotification,
  useQueryParams,
  useRBAC,
  useStrapiApp,
  usePluginListHeaders,
  Layouts,
} from '@strapi/admin/strapi-admin';
import {
  Box,
  Button,
  Flex,
  Main,
  Tr,
  Td,
  Tooltip,
  Typography,
  Badge,
  SingleSelect,
  SingleSelectOption,
  EmptyStateLayout,
  LinkButton,
  Dialog,
  SimpleMenu,
  Menu,
  Tabs,
  Divider,
} from '@strapi/design-system';
import { Download, Lock, More, Pencil, Trash, Upload } from '@strapi/icons';
import { EmptyDocuments } from '@strapi/icons/symbols';
import { useIntl, type IntlShape, type MessageDescriptor } from 'react-intl';
import { useParams, useNavigate, Link as ReactRouterLink, Navigate } from 'react-router-dom';
import { styled } from 'styled-components';

import {
  CreateReleaseFromSkippedDrawer,
  getExistingEntries,
  hasLoadedEveryEntry,
  getSkippedEntriesQuery,
} from '../components/CreateReleaseFromSkippedDrawer';
import { EntryLinkButton } from '../components/EntryLinkButton';
import {
  EntryReasonDrawer,
  getReasonTitle,
  type EntryReasonDetails,
} from '../components/EntryReasonDrawer';
import { InjectionZone } from '../components/InjectionZone';
import { RelativeTime } from '../components/RelativeTime';
import { ReleaseActionMenu } from '../components/ReleaseActionMenu';
import { ReleaseActionOptions } from '../components/ReleaseActionOptions';
import {
  InlineBadge,
  PlannedActionStatus,
  ReleasedActionStatus,
  hasSkipReason,
  isActionNotReady,
} from '../components/ReleaseActionStatus';
import { ReleaseDrawer, type ReleaseDrawerValues } from '../components/ReleaseDrawer';
import { ReleaseStatusBadge } from '../components/ReleaseStatusBadge';
import { HOOKS, PERMISSIONS, PLUGIN_ID } from '../constants';
import {
  GetReleaseActionsQueryParams,
  useGetReleaseActionsQuery,
  useLazyGetReleaseActionsQuery,
  useGetReleaseQuery,
  useGetReleaseSettingsQuery,
  useUpdateReleaseMutation,
  useUpdateReleaseActionMutation,
  usePublishReleaseMutation,
  useDeleteReleaseMutation,
  releaseApi,
} from '../services/release';
import { useTypedDispatch } from '../store/hooks';
import { isBaseQueryError } from '../utils/api';
import { getReleaseDateParts } from '../utils/time';

import type {
  FormattedReleaseAction,
  ReleaseAction,
  ReleaseActionFilter,
  ReleaseActionGroupBy,
} from '../../../shared/contracts/release-actions';
import type { ReleaseDataResponse } from '../../../shared/contracts/releases';
import type { PluginListHeader } from '@strapi/admin/strapi-admin';

// The drawer's rows load 100 first, then twice as many each time it needs more
const REASON_PAGE_SIZE = 100;
// Looking for the opened row stops there: past it, the drawer steps through the table's rows
const MAX_REASON_SEARCH_SIZE = 500;
// A held entry's reason names this many of the entries that held it back, then counts the rest
const BLOCKERS_SHOWN = 5;

const getRunTotals = (release: ReleaseDataResponse) => {
  if (
    !release.releasedAt ||
    release.failureReason === 'failed_before_upgrade' ||
    typeof release.totalSkippedEntries !== 'number'
  ) {
    return null;
  }

  const released = (release.totalPublishedEntries ?? 0) + (release.totalUnpublishedEntries ?? 0);

  return {
    released,
    skipped: release.totalSkippedEntries,
    total: released + release.totalSkippedEntries,
  };
};

// A run that skipped every entry ran, but released nothing. A release that froze without running
// (`failureReason`) isn't one: it never ran.
const hasRunReleasedNothing = (release: ReleaseDataResponse) => {
  const totals = getRunTotals(release);

  return !release.failureReason && totals !== null && totals.total > 0 && totals.released === 0;
};

/**
 * How a row names its entry: by its main field, else "Untitled". An entry gone once its release
 * ran is a "Deleted entry".
 */
const getEntryNaming = (
  { entry, contentType }: Pick<FormattedReleaseAction, 'entry' | 'contentType'>,
  isFrozen: boolean,
  formatMessage: IntlShape['formatMessage']
) => {
  const isDeleted = isFrozen && !entry;
  const isUntitled = !isDeleted && !contentType.mainFieldValue;

  if (isDeleted) {
    return {
      isDeleted,
      isUntitled,
      entryName: formatMessage({
        id: 'content-releases.pages.ReleaseDetails.table.deleted-entry',
        defaultMessage: 'Deleted entry',
      }),
    };
  }

  if (isUntitled) {
    return {
      isDeleted,
      isUntitled,
      entryName: formatMessage({
        id: 'content-releases.pages.ReleaseDetails.table.untitled',
        defaultMessage: 'Untitled',
      }),
    };
  }

  return { isDeleted, isUntitled, entryName: `${contentType.mainFieldValue}` };
};

type ReleaseTabValue = 'all' | ReleaseActionFilter;

interface ReleaseTab {
  value: ReleaseTabValue;
  label: MessageDescriptor;
  count?: number;
}

const ALL_TAB_LABEL = {
  id: 'content-releases.pages.ReleaseDetails.tab.all',
  defaultMessage: 'All',
};

const getReleaseTabs = (release: ReleaseDataResponse): ReleaseTab[] => {
  if (release.releasedAt) {
    const totals = getRunTotals(release);

    if (!totals) {
      return [{ value: 'all', label: ALL_TAB_LABEL }];
    }

    return [
      { value: 'all', label: ALL_TAB_LABEL, count: totals.total },
      {
        value: 'released',
        label: {
          id: 'content-releases.pages.ReleaseDetails.tab.released',
          defaultMessage: 'Released',
        },
        count: totals.released,
      },
      {
        value: 'skipped',
        label: {
          id: 'content-releases.pages.ReleaseDetails.tab.skipped',
          defaultMessage: 'Skipped',
        },
        count: totals.skipped,
      },
    ];
  }

  const total = release.actions.meta.count;
  const { notReadyCount } = release.actions.meta;

  return [
    { value: 'all', label: ALL_TAB_LABEL, count: total },
    {
      value: 'ready',
      label: { id: 'content-releases.pages.ReleaseDetails.tab.ready', defaultMessage: 'Ready' },
      count: notReadyCount === undefined ? undefined : total - notReadyCount,
    },
    {
      value: 'notReady',
      label: {
        id: 'content-releases.pages.ReleaseDetails.tab.not-ready',
        defaultMessage: 'Not ready',
      },
      count: notReadyCount,
    },
  ];
};

/* -------------------------------------------------------------------------------------------------
 * ReleaseDetailsLayout
 * -----------------------------------------------------------------------------------------------*/
const ReleaseInfoWrapper = styled(Flex)`
  align-self: stretch;
  border-bottom-right-radius: ${({ theme }) => theme.borderRadius};
  border-bottom-left-radius: ${({ theme }) => theme.borderRadius};
  border-top: 1px solid ${({ theme }) => theme.colors.neutral150};
`;

interface ReleaseDetailsLayoutProps {
  toggleEditDrawer: () => void;
  toggleWarningSubmit: () => void;
  children: React.ReactNode;
}

/**
 * What the toast says of a run that released nothing: the entry that held back an `all_or_nothing`
 * run, when the run recorded one. What failed in an `allow_partial` run was only skipped.
 */
const useFailedRunMessage = (release?: Pick<ReleaseDataResponse, 'releaseCondition'>) => {
  const { formatMessage } = useIntl();
  const [getBlockingActions] = useLazyGetReleaseActionsQuery();

  return async (releaseId: string, error: string) => {
    const blocking =
      release?.releaseCondition === 'all_or_nothing'
        ? (await getBlockingActions({ releaseId, filter: 'blocking', page: 1, pageSize: 1 })).data
        : undefined;
    const [blocker] = Object.values(blocking?.data ?? {}).flat();

    if (!blocker) {
      return formatMessage(
        {
          id: 'content-releases.pages.ReleaseDetails.publish-notification-failed',
          defaultMessage: 'Nothing was released: {error}',
        },
        { error }
      );
    }

    return formatMessage(
      {
        id: 'content-releases.pages.ReleaseDetails.publish-notification-failed-held',
        defaultMessage:
          'Nothing was released, held back by {entry}{others, plural, =0 {} one { and # other entry} other { and # other entries}}: {error}',
      },
      {
        entry: getEntryNaming(blocker, true, formatMessage).entryName,
        others: (blocking?.meta.pagination.total ?? 1) - 1,
        error,
      }
    );
  };
};

const ReleaseDetailsLayout = ({
  toggleEditDrawer,
  toggleWarningSubmit,
  children,
}: ReleaseDetailsLayoutProps) => {
  const { formatMessage, formatDate, formatTime } = useIntl();
  const { releaseId } = useParams<{ releaseId: string }>();
  const {
    data,
    isLoading: isLoadingDetails,
    error,
  } = useGetReleaseQuery(
    { id: releaseId! },
    {
      skip: !releaseId,
    }
  );
  const [publishRelease, { isLoading: isPublishing }] = usePublishReleaseMutation();
  const { toggleNotification } = useNotification();
  const { _unstableFormatAPIError: formatAPIError } = useAPIErrorHandler();
  const { allowedActions } = useRBAC(Object.values(PERMISSIONS).flat());
  const { canCreate, canCreateAction, canUpdate, canDelete, canPublish } = allowedActions;
  const dispatch = useTypedDispatch();
  const [isSkippedDrawerOpen, setIsSkippedDrawerOpen] = React.useState(false);

  const release = data?.data;
  // A plugin made the release read-only: it can't be edited, deleted or published here. Its
  // entries can still be added and removed
  const isReadOnly = release?.readOnly === true;
  const getFailedRunMessage = useFailedRunMessage(release);
  // Creating the release adds its actions, so it takes both permissions, as the route does.
  // A run that failed before the upgrade may have released some entries without recording which,
  // so the page doesn't offer to release them again.
  const canCreateFromSkipped =
    Boolean(release?.releasedAt) &&
    (release?.status === 'partial' || release?.status === 'failed') &&
    release?.failureReason !== 'failed_before_upgrade' &&
    !isReadOnly &&
    canCreate &&
    canCreateAction;
  const { data: skippedData } = useGetReleaseActionsQuery(getSkippedEntriesQuery(releaseId!), {
    skip: !canCreateFromSkipped,
  });

  const handlePublishRelease = (id: string) => async () => {
    const response = await publishRelease({ id });

    if ('data' in response) {
      const { totalEntries, totalPublishedEntries, totalUnpublishedEntries, totalSkippedEntries } =
        response.data.meta;

      if (response.data.data.status === 'partial') {
        toggleNotification({
          type: 'warning',
          message: formatMessage(
            {
              id: 'content-releases.pages.ReleaseDetails.publish-notification-partial',
              defaultMessage:
                'Released {released} of {total, plural, one {# entry} other {# entries}}, {skipped} skipped',
            },
            {
              released: totalPublishedEntries + totalUnpublishedEntries,
              total: totalEntries,
              skipped: totalSkippedEntries,
            }
          ),
        });
      } else {
        toggleNotification({
          type: 'success',
          message: formatMessage({
            id: 'content-releases.pages.ReleaseDetails.publish-notification-success',
            defaultMessage: 'Release was published successfully.',
          }),
        });
      }
    } else if (isBaseQueryError(response.error)) {
      const error = response.error;
      const apiError = formatAPIError(error);
      // A run that failed sends the release it froze: it ran and released nothing. Without it,
      // the publish was refused, e.g. a blocked release.
      const hasRunFailed =
        'details' in error &&
        typeof error.details === 'object' &&
        error.details !== null &&
        'release' in error.details;

      toggleNotification({
        type: 'danger',
        message: hasRunFailed ? await getFailedRunMessage(id, apiError) : apiError,
      });
    } else {
      // Otherwise, the response returns an object with 'error', handle a generic error
      toggleNotification({
        type: 'danger',
        message: formatMessage({ id: 'notification.error', defaultMessage: 'An error occurred' }),
      });
    }
  };

  const handleRefresh = () => {
    dispatch(
      releaseApi.util.invalidateTags([
        { type: 'ReleaseAction', id: 'LIST' },
        { type: 'Release', id: releaseId },
      ])
    );
  };

  const getCreatedByUser = () => {
    if (!release?.createdBy) {
      return null;
    }

    // Favor the username
    if (release.createdBy.username) {
      return release.createdBy.username;
    }

    // Firstname may not exist if created with SSO
    if (release.createdBy.firstname) {
      return `${release.createdBy.firstname} ${release.createdBy.lastname || ''}`.trim();
    }

    // All users must have at least an email
    return release.createdBy.email;
  };

  if (isLoadingDetails) {
    return <Page.Loading />;
  }

  if ((isBaseQueryError(error) && 'code' in error) || !release) {
    return (
      <Navigate
        to=".."
        state={{
          errors: [
            {
              // @ts-expect-error – TODO: fix this weird error flow
              code: error?.code,
            },
          ],
        }}
      />
    );
  }

  const totalEntries = release.actions.meta.count || 0;
  // Entries deleted since the run can't be carried over. Unloaded ones may still exist.
  const hasSkippedEntriesToCarryOver =
    skippedData !== undefined &&
    (getExistingEntries(skippedData).length > 0 || !hasLoadedEveryEntry(skippedData));
  const showCreateFromSkipped = canCreateFromSkipped && hasSkippedEntriesToCarryOver;
  const hasCreatedByUser = Boolean(getCreatedByUser());

  const numberOfEntriesText = formatMessage(
    {
      id: 'content-releases.pages.Details.header-subtitle',
      defaultMessage: '{number, plural, =0 {No entries} one {# entry} other {# entries}}',
    },
    { number: totalEntries }
  );

  // A release that ran shows when. One that missed its schedule or failed before the upgrade never
  // ran: it shows when it was scheduled for, not when it was frozen.
  const getHeaderDate = () => {
    if (release.releasedAt && !release.failureReason) {
      return {
        message: hasRunReleasedNothing(release)
          ? {
              id: 'content-releases.pages.ReleaseDetails.header-subtitle.ran-on',
              defaultMessage: 'Ran on {date} at {time} ({offset})',
            }
          : {
              id: 'content-releases.pages.ReleaseDetails.header-subtitle.released-on',
              defaultMessage: 'Released on {date} at {time} ({offset})',
            },
        date: new Date(release.releasedAt),
        timeZone: release.timezone,
      };
    }

    if (release.scheduledAt && release.timezone) {
      return {
        message: {
          id: 'content-releases.pages.ReleaseDetails.header-subtitle.scheduled',
          defaultMessage: 'Scheduled for {date} at {time} ({offset})',
        },
        date: new Date(release.scheduledAt),
        timeZone: release.timezone,
      };
    }

    return null;
  };

  const headerDate = getHeaderDate();
  const dateText = headerDate
    ? formatMessage(
        headerDate.message,
        getReleaseDateParts({ formatDate, formatTime }, headerDate.date, headerDate.timeZone)
      )
    : '';

  // Blocked means running now would release nothing. A stale Ready is still refused by the run,
  // which re-checks every entry
  const getPublishDisabledReason = () => {
    if (release.status === 'empty') {
      return formatMessage({
        id: 'content-releases.pages.ReleaseDetails.publish-disabled.empty',
        defaultMessage: 'This release is empty.',
      });
    }

    if (release.status !== 'blocked') {
      return null;
    }

    return release.releaseCondition === 'allow_partial'
      ? formatMessage({
          id: 'content-releases.pages.ReleaseDetails.publish-disabled.allow_partial',
          defaultMessage: 'Nothing in this release is ready to publish.',
        })
      : formatMessage({
          id: 'content-releases.pages.ReleaseDetails.publish-disabled.all_or_nothing',
          defaultMessage:
            "Some entries aren't ready. This release only publishes when every entry is ready.",
        });
  };

  const publishDisabledReason = getPublishDisabledReason();
  const publishButton = (
    <Button
      size="S"
      variant="default"
      onClick={handlePublishRelease(release.id.toString())}
      loading={isPublishing}
      disabled={publishDisabledReason !== null}
    >
      {formatMessage({
        id: 'content-releases.header.actions.publish',
        defaultMessage: 'Publish',
      })}
    </Button>
  );

  return (
    <Layouts.Root>
      <Main aria-busy={isLoadingDetails}>
        <Layouts.Header
          title={release.name}
          subtitle={
            <Flex gap={2} lineHeight={6}>
              <ReleaseSubtitle
                release={release}
                dateText={dateText}
                numberOfEntriesText={numberOfEntriesText}
              />
            </Flex>
          }
          secondaryAction={
            <Flex gap={2}>
              <ReleaseStatusBadge status={release.status} />
              <InjectionZone area="releaseDetailsView.status" release={release} />
            </Flex>
          }
          navigationAction={<BackButton fallback=".." />}
          primaryAction={
            release.releasedAt ? (
              <Flex gap={2}>
                {/* A release that ran, failed included, can't be deleted: only a planned one can */}
                {showCreateFromSkipped && (
                  <Button
                    size="S"
                    variant="default"
                    onClick={() => setIsSkippedDrawerOpen(true)}
                    aria-label={formatMessage({
                      id: 'content-releases.header.actions.create-from-skipped.label',
                      defaultMessage: 'Create release from skipped entries',
                    })}
                  >
                    {formatMessage({
                      id: 'content-releases.header.actions.create-from-skipped',
                      defaultMessage: 'Create release from skipped',
                    })}
                  </Button>
                )}
              </Flex>
            ) : (
              <Flex gap={2}>
                <SimpleMenuButton
                  label={<More />}
                  variant="tertiary"
                  endIcon={null}
                  paddingLeft="7px"
                  paddingRight="7px"
                  aria-label={formatMessage({
                    id: 'content-releases.header.actions.open-release-actions',
                    defaultMessage: 'Release edit and delete menu',
                  })}
                  popoverPlacement="bottom-end"
                >
                  {!isReadOnly && (
                    <>
                      <Menu.Item
                        disabled={!canUpdate}
                        onSelect={toggleEditDrawer}
                        startIcon={<Pencil />}
                      >
                        {formatMessage({
                          id: 'content-releases.header.actions.edit',
                          defaultMessage: 'Edit',
                        })}
                      </Menu.Item>
                      <Menu.Item
                        disabled={!canDelete}
                        onSelect={toggleWarningSubmit}
                        variant="danger"
                        startIcon={<Trash />}
                      >
                        {formatMessage({
                          id: 'content-releases.header.actions.delete',
                          defaultMessage: 'Delete',
                        })}
                      </Menu.Item>
                    </>
                  )}
                  <ReleaseInfoWrapper
                    direction="column"
                    justifyContent="center"
                    alignItems="flex-start"
                    gap={1}
                    padding={4}
                  >
                    <Typography variant="pi" fontWeight="bold">
                      {formatMessage({
                        id: 'content-releases.header.actions.created',
                        defaultMessage: 'Created',
                      })}
                    </Typography>
                    <Typography variant="pi" color="neutral300">
                      <RelativeTime timestamp={new Date(release.createdAt)} />
                      {formatMessage(
                        {
                          id: 'content-releases.header.actions.created.description',
                          defaultMessage:
                            '{hasCreatedByUser, select, true { by {createdBy}} other { by deleted user}}',
                        },
                        { createdBy: getCreatedByUser(), hasCreatedByUser }
                      )}
                    </Typography>
                  </ReleaseInfoWrapper>
                </SimpleMenuButton>
                <Button size="S" variant="tertiary" onClick={handleRefresh}>
                  {formatMessage({
                    id: 'content-releases.header.actions.refresh',
                    defaultMessage: 'Refresh',
                  })}
                </Button>
                {canPublish && !isReadOnly ? (
                  publishDisabledReason ? (
                    <Tooltip label={publishDisabledReason}>
                      {/* A disabled button takes neither focus nor hover: what holds it does */}
                      <Box tabIndex={0}>{publishButton}</Box>
                    </Tooltip>
                  ) : (
                    publishButton
                  )
                ) : null}
              </Flex>
            )
          }
        />
        {children}
        {showCreateFromSkipped && (
          <CreateReleaseFromSkippedDrawer
            release={release}
            open={isSkippedDrawerOpen}
            onClose={() => setIsSkippedDrawerOpen(false)}
          />
        )}
      </Main>
    </Layouts.Root>
  );
};

interface ReleaseSubtitleProps {
  release: ReleaseDataResponse;
  dateText: string;
  numberOfEntriesText: string;
}

const ReleaseSubtitle = ({ release, dateText, numberOfEntriesText }: ReleaseSubtitleProps) => {
  const { formatMessage } = useIntl();
  const totals = getRunTotals(release);

  const getCountsText = () => {
    if (!totals) {
      return numberOfEntriesText;
    }

    if (totals.total === 0) {
      return formatMessage({
        id: 'content-releases.pages.ReleaseDetails.ran-empty',
        defaultMessage: 'This release ran with no entries.',
      });
    }

    // Also a release that missed its schedule: it never ran, so "Released 0 of" would read as a run
    if (totals.released === 0) {
      return formatMessage({
        id: 'content-releases.pages.ReleaseDetails.header-subtitle.nothing-released',
        defaultMessage: 'Nothing was released',
      });
    }

    return formatMessage(
      {
        id: 'content-releases.pages.ReleaseDetails.header-subtitle.released',
        defaultMessage: 'Released {released} of {total, plural, one {# entry} other {# entries}}',
      },
      totals
    );
  };

  // A planned release: its entries, then when it's scheduled for. A release that ran: when, then
  // what the run did
  const parts = (
    release.releasedAt ? [dateText, getCountsText()] : [numberOfEntriesText, dateText]
  ).filter(Boolean);

  return (
    <Typography textColor="neutral600" variant="epsilon">
      {parts.map((part, index) => (
        <React.Fragment key={part}>
          {index > 0 && ' • '}
          <span>{part}</span>
        </React.Fragment>
      ))}
      {totals && totals.skipped > 0 && (
        <>
          {' • '}
          <Typography textColor="danger600" variant="epsilon">
            {formatMessage(
              {
                id: 'content-releases.pages.ReleaseDetails.header-subtitle.skipped',
                defaultMessage: '{skipped} skipped',
              },
              { skipped: totals.skipped }
            )}
          </Typography>
        </>
      )}
    </Typography>
  );
};

// Row actions (open entry, remove) stay out of the way until the row is hovered or focused; opacity
// keeps their space reserved so nothing shifts, and touch devices (no hover) always show them.
const RowActions = styled(Flex)`
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;

  tr:hover &,
  tr:focus-within & {
    opacity: 1;
    pointer-events: auto;
  }

  @media (hover: none) {
    opacity: 1;
    pointer-events: auto;
  }
`;

const SimpleMenuButton = styled(SimpleMenu)`
  & > span {
    display: flex;
  }
`;

/* -------------------------------------------------------------------------------------------------
 * ReleaseDetailsBody
 * -----------------------------------------------------------------------------------------------*/
const GROUP_BY_OPTIONS = ['contentType', 'locale', 'action'] as const;
const GROUP_BY_OPTIONS_NO_LOCALE = ['contentType', 'action'] as const;
type ReleaseDetailsHeader = {
  label: MessageDescriptor;
  name: string;
};

type ReleaseDetailsTableHeader = PluginListHeader<FormattedReleaseAction>;

/** Arguments of the `INJECT_COLUMN_IN_RELEASE_DETAILS_TABLE` hook */
interface InjectReleaseDetailsColumnsArgs {
  displayedHeaders: ReleaseDetailsTableHeader[];
}

/** Props of the component a plugin shows above each group of entries */
interface ReleaseGroupHeaderProps {
  /** The name the server gave the group */
  groupName: string;
  /** The entries of the group on this page */
  actions: FormattedReleaseAction[];
  release: ReleaseDataResponse;
}

/** A way to group the entries that a plugin adds, sent to the server as `groupBy=plugin::<id>` */
interface ReleaseGroupByOption {
  pluginId: string;
  label: MessageDescriptor | string;
  /** Shown instead of the group's name. Without it, the name shows in a badge */
  GroupHeader?: React.ComponentType<ReleaseGroupHeaderProps>;
}

interface InjectReleaseGroupByOptionsArgs {
  /** Empty: plugins add their options. Core's are always offered first */
  options: ReleaseGroupByOption[];
}

const isGroupByOption = (option: unknown): option is ReleaseGroupByOption => {
  if (typeof option !== 'object' || option === null) {
    return false;
  }

  const { pluginId, label } = option as Partial<ReleaseGroupByOption>;

  return (
    typeof pluginId === 'string' &&
    (typeof label === 'string' ||
      (typeof label === 'object' && label !== null && typeof label.id === 'string'))
  );
};

const getGroupByOptionLabel = (value: (typeof GROUP_BY_OPTIONS)[number]) => {
  if (value === 'locale') {
    return {
      id: 'content-releases.pages.ReleaseDetails.groupBy.option.locales',
      defaultMessage: 'Locales',
    };
  }

  if (value === 'action') {
    return {
      id: 'content-releases.pages.ReleaseDetails.groupBy.option.actions',
      defaultMessage: 'Actions',
    };
  }

  return {
    id: 'content-releases.pages.ReleaseDetails.groupBy.option.content-type',
    defaultMessage: 'Content-Types',
  };
};

/** A lock next to an entry a plugin made read-only, with its reason on hover and focus */
const ReadOnlyActionLock = ({ reason }: { reason?: string }) => {
  const { formatMessage } = useIntl();
  const label =
    reason?.trim() ||
    formatMessage({
      id: 'content-releases.pages.ReleaseDetails.entry-read-only',
      defaultMessage: 'You can’t change this entry.',
    });

  return (
    <Tooltip label={label}>
      <Flex tabIndex={0} role="img" aria-label={label} shrink={0}>
        <Lock fill="neutral500" width="1.2rem" height="1.2rem" aria-hidden />
      </Flex>
    </Tooltip>
  );
};

/** The reason a plugin made the release read-only, then what plugins show about the release */
const ReleaseInformations = ({
  release,
  marginBottom,
}: {
  release: ReleaseDataResponse;
  marginBottom?: 4;
}) => {
  const getPlugin = useStrapiApp('ReleaseInformations', (state) => state.getPlugin);
  const hasInformations =
    (getPlugin(PLUGIN_ID)?.getInjectedComponents('releaseDetailsView', 'informations') ?? [])
      .length > 0;
  const readOnlyReason = release.readOnly ? release.readOnlyReason : undefined;

  if (!readOnlyReason && !hasInformations) {
    return null;
  }

  return (
    <Flex direction="column" alignItems="stretch" gap={4} marginBottom={marginBottom}>
      {readOnlyReason && (
        <div className="flex items-start gap-2 rounded-md border border-border bg-muted p-4">
          <Lock fill="neutral600" width="1.6rem" height="1.6rem" aria-hidden />
          <Typography>{readOnlyReason}</Typography>
        </div>
      )}
      <InjectionZone area="releaseDetailsView.informations" release={release} />
    </Flex>
  );
};

interface ReleaseDetailsBodyProps {
  releaseId: string;
}

const ReleaseDetailsBody = ({ releaseId }: ReleaseDetailsBodyProps) => {
  const { formatMessage } = useIntl();
  // The row whose reason the drawer shows
  const [reasonActionId, setReasonActionId] = React.useState<ReleaseAction['id'] | null>(null);
  const [reasonPageSize, setReasonPageSize] = React.useState(REASON_PAGE_SIZE);
  const [{ query }, setQuery] = useQueryParams<GetReleaseActionsQueryParams>();
  const { toggleNotification } = useNotification();
  const { _unstableFormatAPIError: formatAPIError } = useAPIErrorHandler();
  const {
    data: releaseData,
    isLoading: isReleaseLoading,
    error: releaseError,
  } = useGetReleaseQuery({ id: releaseId });
  const {
    allowedActions: { canUpdate },
  } = useRBAC(Object.values(PERMISSIONS).flat());
  const runHookWaterfall = useStrapiApp('ReleaseDetailsPage', (state) => state.runHookWaterfall);

  // TODO: in v6, move i18n to the column hook and remove the locale hook
  const { displayedHeaders, hasI18nEnabled } = React.useMemo(
    () =>
      runHookWaterfall<{ displayedHeaders: ReleaseDetailsHeader[]; hasI18nEnabled: boolean }>(
        'ContentReleases/pages/ReleaseDetails/add-locale-in-releases',
        {
          displayedHeaders: [
            {
              label: {
                id: 'content-releases.page.ReleaseDetails.table.header.label.name',
                defaultMessage: 'name',
              },
              name: 'name',
            },
          ],
          hasI18nEnabled: false,
        }
      ),
    [runHookWaterfall]
  );

  const coreHeaders = React.useMemo<ReleaseDetailsTableHeader[]>(
    () => [
      ...displayedHeaders,
      {
        label: {
          id: 'content-releases.page.ReleaseDetails.table.header.label.content-type',
          defaultMessage: 'content-type',
        },
        name: 'content-type',
      },
      {
        label: {
          id: 'content-releases.page.ReleaseDetails.table.header.label.action',
          defaultMessage: 'action',
        },
        name: 'action',
      },
      {
        label: {
          id: 'content-releases.page.ReleaseDetails.table.header.label.status',
          defaultMessage: 'status',
        },
        name: 'status',
      },
    ],
    [displayedHeaders]
  );

  const headers = usePluginListHeaders<FormattedReleaseAction>(
    HOOKS.INJECT_COLUMN_IN_RELEASE_DETAILS_TABLE,
    coreHeaders,
    { first: 'name' }
  );

  // A handler that returns nothing leaves no options rather than breaking the page
  const injectedGroupByOptions = (
    runHookWaterfall(HOOKS.INJECT_RELEASE_GROUP_BY_OPTIONS, {
      options: [],
    }) as InjectReleaseGroupByOptionsArgs | undefined
  )?.options;
  // A plugin option without a plugin id or a label can't be sent or shown: leave it out
  const pluginGroupByOptions = Array.isArray(injectedGroupByOptions)
    ? injectedGroupByOptions
        .filter(isGroupByOption)
        // One option per plugin, as the server takes one group by per plugin
        .filter(
          (option, index, all) => all.findIndex((o) => o.pluginId === option.pluginId) === index
        )
    : [];
  const selectedPluginGroupBy = pluginGroupByOptions.find(
    ({ pluginId }) => `plugin::${pluginId}` === query?.groupBy
  );

  const release = releaseData?.data;
  // A plugin group by that is no longer offered falls back to core's default, as the server
  // would refuse it
  const selectedGroupBy: ReleaseActionGroupBy =
    query?.groupBy?.startsWith('plugin::') && !selectedPluginGroupBy
      ? 'contentType'
      : query?.groupBy || 'contentType';
  const tabs = release ? getReleaseTabs(release) : [];
  const activeTab = tabs.find(({ value }) => value === query?.filter)?.value ?? 'all';
  const actionsQuery: GetReleaseActionsQueryParams = {
    ...query,
    // Without `groupBy` in the URL, none is sent, so the server keeps its order
    groupBy: query?.groupBy ? selectedGroupBy : undefined,
    filter: activeTab === 'all' ? undefined : activeTab,
  };

  const {
    isLoading,
    // `currentData` is cleared only when the tab, group or page changes: a reload after an
    // entry's change keeps the rows on screen instead of the table's loader
    currentData,
    isError,
    data,
    error: releaseActionsError,
  } = useGetReleaseActionsQuery(
    {
      ...actionsQuery,
      releaseId,
    },
    { skip: !release }
  );

  const reasonFilter: ReleaseActionFilter = release?.releasedAt ? 'skipped' : 'notReady';
  const {
    // `data`, not `currentData`, for the drawer: the rows already loaded stay while more load
    data: reasonData,
    currentData: currentReasonData,
    isFetching: isFetchingReasons,
  } = useGetReleaseActionsQuery(
    {
      releaseId,
      filter: reasonFilter,
      groupBy: selectedGroupBy,
      page: 1,
      pageSize: reasonPageSize,
    },
    { skip: !release || reasonActionId === null }
  );

  // A row past the rows loaded so far: load more until it's among them. On the loaded rows of
  // these very args only, so a failed load doesn't grow it again and again.
  React.useEffect(() => {
    if (reasonActionId === null || !currentReasonData) {
      return;
    }

    const { total, pageSize } = currentReasonData.meta.pagination;
    const isLoaded = Object.values(currentReasonData.data)
      .flat()
      .some(({ id }) => id === reasonActionId);
    if (!isLoaded && total > pageSize && pageSize < MAX_REASON_SEARCH_SIZE) {
      setReasonPageSize(Math.min(pageSize * 2, MAX_REASON_SEARCH_SIZE));
    }
  }, [reasonActionId, currentReasonData]);

  // What held back the others of an `all_or_nothing` run: a held entry's reason names them
  const { currentData: blockingData } = useGetReleaseActionsQuery(
    {
      releaseId,
      filter: 'blocking',
      groupBy: selectedGroupBy,
      page: 1,
      pageSize: BLOCKERS_SHOWN,
    },
    {
      skip:
        !release?.releasedAt ||
        release.releaseCondition !== 'all_or_nothing' ||
        reasonActionId === null,
    }
  );

  const [updateReleaseAction] = useUpdateReleaseActionMutation();

  const handleChangeType = async (
    type: ReleaseAction['type'],
    actionId: ReleaseAction['id'],
    actionPath: [string, number]
  ) => {
    const response = await updateReleaseAction({
      params: {
        releaseId,
        actionId,
      },
      body: {
        type,
      },
      query: actionsQuery, // We are passing the query params to make optimistic updates
      actionPath, // We are passing the action path to found the position in the cache of the action for optimistic updates
    });

    if ('error' in response) {
      if (isBaseQueryError(response.error)) {
        // The API's error, e.g. why the entry can't be changed
        toggleNotification({
          type: 'danger',
          message: formatAPIError(response.error),
        });
      } else {
        // Otherwise, the response returns an object with 'error', handle a generic error
        toggleNotification({
          type: 'danger',
          message: formatMessage({ id: 'notification.error', defaultMessage: 'An error occurred' }),
        });
      }
    }
  };

  if (isLoading || isReleaseLoading) {
    return <Page.Loading />;
  }

  const releaseActions = data?.data;
  const releaseMeta = data?.meta;
  const contentTypes = releaseMeta?.contentTypes || {};

  if (isBaseQueryError(releaseError) || !release) {
    const errorsArray = [];
    if (releaseError && 'code' in releaseError) {
      errorsArray.push({
        code: releaseError.code,
      });
    }
    if (releaseActionsError && 'code' in releaseActionsError) {
      errorsArray.push({
        code: releaseActionsError.code,
      });
    }
    return (
      <Navigate
        to=".."
        state={{
          errors: errorsArray,
        }}
      />
    );
  }

  if (isError || !releaseActions) {
    return <Page.Error />;
  }

  const hasNoActions = release.actions.meta.count === 0 && Object.keys(releaseActions).length === 0;

  if (hasNoActions && release.releasedAt) {
    return (
      <Layouts.Content>
        <ReleaseInformations release={release} marginBottom={4} />
        <EmptyStateLayout
          icon={<EmptyDocuments width="16rem" />}
          content={formatMessage({
            id: 'content-releases.pages.ReleaseDetails.ran-empty',
            defaultMessage: 'This release ran with no entries.',
          })}
        />
      </Layouts.Content>
    );
  }

  if (hasNoActions) {
    return (
      <Layouts.Content>
        <ReleaseInformations release={release} marginBottom={4} />
        <EmptyStateLayout
          action={
            <LinkButton
              tag={ReactRouterLink}
              to={{
                pathname: '/content-manager',
              }}
              style={{ textDecoration: 'none' }}
              variant="secondary"
            >
              {formatMessage({
                id: 'content-releases.page.Details.button.openContentManager',
                defaultMessage: 'Open the Content Manager',
              })}
            </LinkButton>
          }
          icon={<EmptyDocuments width="16rem" />}
          content={formatMessage({
            id: 'content-releases.pages.Details.tab.emptyEntries',
            defaultMessage:
              'This release is empty. Open the Content Manager, select an entry and add it to the release.',
          })}
        />
      </Layouts.Content>
    );
  }

  const groupByLabel = formatMessage({
    id: 'content-releases.pages.ReleaseDetails.groupBy.aria-label',
    defaultMessage: 'Group by',
  });
  const options = hasI18nEnabled ? GROUP_BY_OPTIONS : GROUP_BY_OPTIONS_NO_LOCALE;
  const formatLabel = (label: MessageDescriptor | string) =>
    typeof label === 'string' ? label : formatMessage(label);
  const GroupHeader = selectedPluginGroupBy?.GroupHeader;

  const isOutcomeUnknown = release.failureReason === 'failed_before_upgrade';

  type RowAction = (typeof releaseActions)[string][number];

  const hasReason = (action: RowAction) =>
    release.releasedAt ? hasSkipReason(action.outcome, isOutcomeUnknown) : isActionNotReady(action);

  // Every content type of the rows the drawer can show, whichever request loaded them
  const reasonContentTypes = {
    ...contentTypes,
    ...reasonData?.meta.contentTypes,
    ...blockingData?.meta.contentTypes,
  };

  const toReasonDetails = (action: RowAction): EntryReasonDetails => ({
    id: action.id,
    ...getEntryNaming(action, Boolean(release.releasedAt), formatMessage),
    contentTypeName: action.contentType.displayName,
    localeCode: hasI18nEnabled ? action.locale?.code : undefined,
    action: action.type,
    outcome: release.releasedAt ? action.outcome : null,
    reason: action.reason,
    missingReason:
      !release.releasedAt && !action.reason
        ? action.isEntryValid === false
          ? 'unrecorded'
          : 'unchecked'
        : undefined,
    location: {
      contentTypeUid: action.contentType.uid,
      kind: reasonContentTypes[action.contentType.uid]?.kind,
      documentId: action.entryDocumentId,
      locale: action.locale?.code,
      showErrors: (action.reason?.validation?.errors.length ?? 0) > 0,
    },
  });

  const tableOrder = new Map(
    Object.values(releaseActions)
      .flat()
      .map(({ id }, index) => [id, index])
  );
  // The drawer steps through every row with a reason once they've loaded, the table's until then.
  // A row that has no reason there is from other rows, e.g. the planned release's before it ran.
  const reasonWindow =
    reasonData &&
    Object.values(reasonData.data)
      .flat()
      .some((action) => action.id === reasonActionId && hasReason(action))
      ? reasonData
      : undefined;
  const reasonRows = reasonWindow?.data ?? releaseActions;
  const reasonPagination = reasonWindow?.meta.pagination;
  const reasonItems = Object.values(reasonRows)
    .flat()
    .filter(hasReason)
    .sort(
      (a, b) =>
        (tableOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
        (tableOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER)
    )
    .map(toReasonDetails);
  const blockers = blockingData && {
    items: Object.values(blockingData.data).flat().map(toReasonDetails),
    total: blockingData.meta.pagination.total,
  };

  return (
    <Layouts.Content>
      <Flex gap={4} direction="column" alignItems="stretch">
        <ReleaseInformations release={release} />
        <Tabs.Root
          variant="simple"
          value={activeTab}
          // Tabs and grouping are views of the page: replace, so Back leaves the page
          onValueChange={(value) =>
            setQuery(
              {
                filter: value === 'all' ? undefined : (value as ReleaseActionFilter),
                page: 1,
              },
              'push',
              true
            )
          }
        >
          <Tabs.List
            aria-label={formatMessage({
              id: 'content-releases.pages.ReleaseDetails.tab-group.label',
              defaultMessage: 'Entries by status',
            })}
          >
            {tabs.map(({ value, label, count }) => (
              <Tabs.Trigger
                key={value}
                value={value}
                aria-label={
                  count !== undefined
                    ? formatMessage(
                        {
                          id: 'content-releases.pages.ReleaseDetails.tab.label-with-count',
                          defaultMessage: '{label} ({count})',
                        },
                        { label: formatMessage(label), count }
                      )
                    : undefined
                }
              >
                <Flex tag="span" gap={2}>
                  {formatMessage(label)}
                  {/* The same badge on every tab: the count keeps its size when its tab is picked */}
                  {count !== undefined && (
                    <InlineBadge active={value === activeTab}>{count}</InlineBadge>
                  )}
                </Flex>
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          <Divider />
        </Tabs.Root>
        <Flex>
          <SingleSelect
            placeholder={groupByLabel}
            aria-label={groupByLabel}
            customizeContent={(value) =>
              formatMessage(
                {
                  id: `content-releases.pages.ReleaseDetails.groupBy.label`,
                  defaultMessage: `Group by {groupBy}`,
                },
                {
                  groupBy: value,
                }
              )
            }
            value={
              selectedPluginGroupBy
                ? formatLabel(selectedPluginGroupBy.label)
                : formatMessage(
                    getGroupByOptionLabel(selectedGroupBy as (typeof GROUP_BY_OPTIONS)[number])
                  )
            }
            onChange={(value) => setQuery({ groupBy: value as ReleaseActionGroupBy }, 'push', true)}
          >
            {options.map((option) => (
              <SingleSelectOption key={option} value={option}>
                {formatMessage(getGroupByOptionLabel(option))}
              </SingleSelectOption>
            ))}
            {pluginGroupByOptions.map(({ pluginId, label }) => (
              <SingleSelectOption key={pluginId} value={`plugin::${pluginId}`}>
                {formatLabel(label)}
              </SingleSelectOption>
            ))}
          </SingleSelect>
        </Flex>
        {Object.keys(releaseActions).length === 0 && (
          <EmptyStateLayout
            icon={<EmptyDocuments width="16rem" />}
            content={formatMessage({
              id: 'content-releases.pages.ReleaseDetails.tab.empty-filter',
              defaultMessage: 'No entries to show here.',
            })}
          />
        )}
        {Object.keys(releaseActions).map((key) => (
          <Flex key={`releases-group-${key}`} gap={4} direction="column" alignItems="stretch">
            <Flex role="separator" aria-label={key}>
              {GroupHeader ? (
                <GroupHeader groupName={key} actions={releaseActions[key]} release={release} />
              ) : (
                <Badge>{key}</Badge>
              )}
            </Flex>
            <Table.Root
              rows={releaseActions[key]}
              headers={headers}
              isLoading={isLoading || !currentData}
            >
              <Table.Content>
                <Table.Head>
                  {headers.map(({ label, name }) => (
                    <Table.HeaderCell key={name} label={label} name={name} />
                  ))}
                </Table.Head>
                <Table.Loading />
                <Table.Body>
                  {releaseActions[key].map((action, actionIndex) => {
                    const { id, contentType, locale, type, entry, isEntryValid, outcome } = action;
                    // A plugin flags the entries this user can't change. A release that ran has
                    // nothing left to change
                    const isActionReadOnly = action.readOnly === true && !release.releasedAt;
                    const reasonDetails = toReasonDetails(action);
                    const { isDeleted, isUntitled, entryName } = reasonDetails;
                    const textColor = isDeleted ? 'neutral500' : undefined;
                    const openReason = () => setReasonActionId(id);
                    const reasonTitle = getReasonTitle(reasonDetails);
                    const reasonLabel = reasonTitle ? formatMessage(reasonTitle) : null;
                    const entryLink = !isDeleted && <EntryLinkButton {...reasonDetails.location} />;

                    return (
                      <Tr key={id}>
                        {headers.map(({ name, cellFormatter }) => {
                          switch (name) {
                            case 'name':
                              return (
                                <Td key={name} width="25%" maxWidth="200px">
                                  <Flex gap={2}>
                                    {isDeleted || isUntitled ? (
                                      <ItalicName
                                        ellipsis
                                        textColor={isDeleted ? 'neutral500' : undefined}
                                      >
                                        {entryName}
                                      </ItalicName>
                                    ) : (
                                      <Typography ellipsis>{entryName}</Typography>
                                    )}
                                    {isActionReadOnly && (
                                      <ReadOnlyActionLock reason={action.readOnlyReason} />
                                    )}
                                  </Flex>
                                </Td>
                              );
                            case 'locale':
                              return (
                                <Td key={name} width="10%">
                                  <Typography
                                    textColor={textColor}
                                  >{`${locale?.name ? locale.name : '-'}`}</Typography>
                                </Td>
                              );
                            case 'content-type':
                              return (
                                <Td key={name} width="10%">
                                  <Typography textColor={textColor}>
                                    {contentType.displayName || ''}
                                  </Typography>
                                </Td>
                              );
                            case 'action':
                              return (
                                <Td key={name} width="20%">
                                  {release.releasedAt ? (
                                    <Flex gap={2} alignItems="center">
                                      {type === 'publish' ? (
                                        <Upload
                                          fill={textColor ?? 'neutral800'}
                                          width="1.6rem"
                                          height="1.6rem"
                                          aria-hidden
                                        />
                                      ) : (
                                        <Download
                                          fill={textColor ?? 'neutral800'}
                                          width="1.6rem"
                                          height="1.6rem"
                                          aria-hidden
                                        />
                                      )}
                                      <Typography textColor={textColor}>
                                        {formatMessage(
                                          {
                                            id: 'content-releases.pages.ReleaseDetails.table.action-type',
                                            defaultMessage:
                                              '{isPublish, select, true {Publish} other {Unpublish}}',
                                          },
                                          { isPublish: type === 'publish' }
                                        )}
                                      </Typography>
                                    </Flex>
                                  ) : (
                                    <ReleaseActionOptions
                                      selected={type}
                                      onChange={(nextType) =>
                                        handleChangeType(nextType, id, [key, actionIndex])
                                      }
                                      name={`release-action-${id}-type`}
                                      disabled={!canUpdate || isActionReadOnly}
                                    />
                                  )}
                                </Td>
                              );
                            case 'status':
                              return release.releasedAt ? (
                                <Td key={name} width="20%" minWidth="200px">
                                  <ReleasedActionStatus
                                    reasonLabel={reasonLabel}
                                    outcome={outcome}
                                    isOutcomeUnknown={isOutcomeUnknown}
                                    entryName={entryName}
                                    onOpenReason={openReason}
                                  />
                                </Td>
                              ) : (
                                <Td key={name} width="20%" minWidth="200px">
                                  {entry && (
                                    <PlannedActionStatus
                                      reasonLabel={reasonLabel}
                                      action={type}
                                      isEntryValid={isEntryValid}
                                      entryName={entryName}
                                      onOpenReason={openReason}
                                    />
                                  )}
                                </Td>
                              );
                            default:
                              return <Td key={name}>{cellFormatter?.(action)}</Td>;
                          }
                        })}
                        {release.releasedAt ? (
                          <Td>
                            {/* A ran release has nothing to remove: opening the entry is its only action */}
                            <RowActions justifyContent="flex-end">{entryLink}</RowActions>
                          </Td>
                        ) : (
                          <Td>
                            {/* Inline actions, aligned with a ran release: open entry + remove */}
                            <RowActions justifyContent="flex-end" gap={1}>
                              {entryLink}
                              {!isActionReadOnly && (
                                <ReleaseActionMenu.DeleteReleaseActionButton
                                  releaseId={release.id}
                                  actionId={id}
                                />
                              )}
                            </RowActions>
                          </Td>
                        )}
                      </Tr>
                    );
                  })}
                </Table.Body>
              </Table.Content>
            </Table.Root>
          </Flex>
        ))}
        {(releaseMeta?.pagination?.pageCount ?? 0) > 1 && (
          <Pagination.Root
            {...releaseMeta?.pagination}
            defaultPageSize={releaseMeta?.pagination?.pageSize}
          >
            <Pagination.PageSize />
            <Pagination.Links />
          </Pagination.Root>
        )}
      </Flex>
      <EntryReasonDrawer
        items={reasonItems}
        total={reasonPagination?.total}
        onLoadMore={
          reasonPagination && reasonPagination.total > reasonPagination.pageSize
            ? () => setReasonPageSize((size) => size * 2)
            : undefined
        }
        // Only the drawer's own rows load more: the table's step right away
        isLoadingMore={isFetchingReasons && reasonWindow !== undefined}
        selectedId={reasonActionId}
        onSelect={setReasonActionId}
        onClose={() => setReasonActionId(null)}
        release={release}
        blockers={blockers}
      />
    </Layouts.Content>
  );
};

const ItalicName = styled(Typography)`
  font-style: italic;
`;

/* -------------------------------------------------------------------------------------------------
 * ReleaseDetailsPage
 * -----------------------------------------------------------------------------------------------*/
const ReleaseDetailsPage = () => {
  const { formatMessage } = useIntl();
  const { releaseId } = useParams<{ releaseId: string }>();
  const { toggleNotification } = useNotification();
  const { _unstableFormatAPIError: formatAPIError } = useAPIErrorHandler();
  const navigate = useNavigate();
  const [isEditDrawerOpen, setIsEditDrawerOpen] = React.useState(false);
  const [showWarningSubmit, setWarningSubmit] = React.useState(false);

  const {
    isLoading: isLoadingDetails,
    data,
    isSuccess: isSuccessDetails,
  } = useGetReleaseQuery(
    { id: releaseId! },
    {
      skip: !releaseId,
    }
  );
  const { data: settings, isLoading: isLoadingSettings } = useGetReleaseSettingsQuery();
  const [updateRelease, { isLoading: isSubmittingForm }] = useUpdateReleaseMutation();
  const [deleteRelease] = useDeleteReleaseMutation();

  const toggleEditDrawer = () => {
    setIsEditDrawerOpen((prev) => !prev);
  };

  const toggleWarningSubmit = () => setWarningSubmit((prevState) => !prevState);

  if (isLoadingDetails || isLoadingSettings) {
    return (
      <ReleaseDetailsLayout
        toggleEditDrawer={toggleEditDrawer}
        toggleWarningSubmit={toggleWarningSubmit}
      >
        <Page.Loading />
      </ReleaseDetailsLayout>
    );
  }

  if (!releaseId) {
    return <Navigate to=".." />;
  }

  const releaseData = (isSuccessDetails && data?.data) || null;

  const handleEditRelease = async (values: ReleaseDrawerValues) => {
    const response = await updateRelease({ id: releaseId, ...values });

    if ('data' in response) {
      // When the response returns an object with 'data', handle success
      toggleNotification({
        type: 'success',
        message: formatMessage({
          id: 'content-releases.modal.release-updated-notification-success',
          defaultMessage: 'Release updated.',
        }),
      });
      toggleEditDrawer();
    } else if (isBaseQueryError(response.error)) {
      // The API's error, e.g. why the release can't be saved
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

  const handleDeleteRelease = async () => {
    const response = await deleteRelease({
      id: releaseId,
    });

    if ('data' in response) {
      navigate('..');
    } else if (isBaseQueryError(response.error)) {
      // The API's error, e.g. why the release can't be deleted
      toggleNotification({
        type: 'danger',
        message: formatAPIError(response.error),
      });
    } else {
      // Otherwise, the response returns an object with 'error', handle a generic error
      toggleNotification({
        type: 'danger',
        message: formatMessage({ id: 'notification.error', defaultMessage: 'An error occurred' }),
      });
    }
  };

  return (
    <ReleaseDetailsLayout
      toggleEditDrawer={toggleEditDrawer}
      toggleWarningSubmit={toggleWarningSubmit}
    >
      <ReleaseDetailsBody releaseId={releaseId} />
      {releaseData && (
        <ReleaseDrawer
          open={isEditDrawerOpen}
          onClose={toggleEditDrawer}
          onSubmit={handleEditRelease}
          releaseId={releaseData.id}
          title={formatMessage({
            id: 'content-releases.release-drawer.edit.title',
            defaultMessage: 'Edit release',
          })}
          submitLabel={formatMessage({
            id: 'content-releases.release-drawer.form.submit.save',
            defaultMessage: 'Save',
          })}
          isSubmitting={isSubmittingForm}
          initialValues={{
            name: releaseData.name,
            isScheduled: Boolean(releaseData.scheduledAt && releaseData.timezone),
            scheduledAt: releaseData.scheduledAt,
            timezone: releaseData.timezone,
            releaseCondition: releaseData.releaseCondition,
          }}
          defaultTimezone={settings?.data.defaultTimezone}
        />
      )}
      <Dialog.Root open={showWarningSubmit} onOpenChange={toggleWarningSubmit}>
        <ConfirmDialog onConfirm={handleDeleteRelease}>
          {formatMessage({
            id: 'content-releases.dialog.confirmation-message',
            defaultMessage: 'Are you sure you want to delete this release?',
          })}
        </ConfirmDialog>
      </Dialog.Root>
    </ReleaseDetailsLayout>
  );
};

export { ReleaseDetailsPage };
export type {
  InjectReleaseDetailsColumnsArgs,
  InjectReleaseGroupByOptionsArgs,
  ReleaseGroupByOption,
  ReleaseGroupHeaderProps,
};
