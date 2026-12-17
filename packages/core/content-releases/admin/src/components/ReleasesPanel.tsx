import { useRBAC, useQueryParams } from '@strapi/admin/strapi-admin';
import { unstable_useDocumentLayout as useDocumentLayout } from '@strapi/content-manager/strapi-admin';
import { Box, Flex, Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { PERMISSIONS } from '../constants';
import { useGetReleasesForEntryQuery } from '../services/release';
import { getTimezoneOffset } from '../utils/time';

import { ReleaseActionMenu } from './ReleaseActionMenu';

import type { ReleaseAction } from '../../../shared/contracts/release-actions';
import type { PanelComponent, PanelComponentProps } from '@strapi/content-manager/strapi-admin';

const Panel: PanelComponent = ({
  model,
  document,
  documentId,
  collectionType,
}: PanelComponentProps) => {
  const [{ query }] = useQueryParams<{ plugins: { i18n: { locale: string } } }>();
  const locale = query.plugins?.i18n?.locale;

  const {
    edit: { options },
  } = useDocumentLayout(model);
  const { formatMessage, formatDate, formatTime } = useIntl();

  const { allowedActions } = useRBAC(Object.values(PERMISSIONS).flat());
  const { canRead, canDeleteAction } = allowedActions;

  const response = useGetReleasesForEntryQuery(
    {
      contentType: model,
      entryDocumentId: documentId,
      locale,
      hasEntryAttached: true,
    },
    {
      skip: !document,
    }
  );
  const releases = response.data?.data;

  // A publish entry that isn't valid will be skipped or block the release: warn, don't reassure
  const isNotReady = (action: Pick<ReleaseAction, 'type' | 'isEntryValid'>) =>
    action.type === 'publish' && action.isEntryValid !== true;

  const getReleaseColorVariant = (
    action: Pick<ReleaseAction, 'type' | 'isEntryValid'>,
    shade: '100' | '200' | '600'
  ) => {
    if (action.type === 'unpublish') {
      return `secondary${shade}`;
    }

    return isNotReady(action) ? `warning${shade}` : `success${shade}`;
  };

  // Project is not EE or contentType does not have draftAndPublish enabled
  if (!window.strapi.isEE || !options?.draftAndPublish || !canRead) {
    return null;
  }

  if (collectionType === 'collection-types' && (!documentId || documentId === 'create')) {
    return null;
  }

  if (!releases || releases.length === 0) {
    return null;
  }

  return {
    title: formatMessage({
      id: 'content-releases.plugin.name',
      defaultMessage: 'Releases',
    }),
    content: (
      <Flex direction="column" alignItems="stretch" gap={3} width="100%">
        {releases?.map((release) => (
          <Flex
            key={release.id}
            direction="column"
            alignItems="start"
            borderWidth="1px"
            borderStyle="solid"
            borderColor={getReleaseColorVariant(release.actions[0], '200')}
            overflow="hidden"
            hasRadius
          >
            <Box
              paddingTop={3}
              paddingBottom={3}
              paddingLeft={4}
              paddingRight={4}
              background={getReleaseColorVariant(release.actions[0], '100')}
              width="100%"
            >
              <Typography
                fontSize={1}
                variant="pi"
                textColor={getReleaseColorVariant(release.actions[0], '600')}
              >
                {isNotReady(release.actions[0])
                  ? formatMessage({
                      id: 'content-releases.content-manager-edit-view.list-releases.not-ready',
                      defaultMessage: 'Not ready to be published in',
                    })
                  : formatMessage(
                      {
                        id: 'content-releases.content-manager-edit-view.list-releases.title',
                        defaultMessage:
                          '{isPublish, select, true {Will be published in} other {Will be unpublished in}}',
                      },
                      { isPublish: release.actions[0].type === 'publish' }
                    )}
              </Typography>
            </Box>
            <Flex padding={4} direction="column" gap={2} width="100%" alignItems="flex-start">
              <Typography fontSize={2} fontWeight="bold" variant="omega" textColor="neutral700">
                {release.name}
              </Typography>
              {release.scheduledAt && release.timezone && (
                <Typography variant="pi" textColor="neutral600">
                  {formatMessage(
                    {
                      id: 'content-releases.content-manager-edit-view.scheduled.date',
                      defaultMessage: '{date} at {time} ({offset})',
                    },
                    {
                      date: formatDate(new Date(release.scheduledAt), {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                        timeZone: release.timezone,
                      }),
                      time: formatTime(new Date(release.scheduledAt), {
                        hourCycle: 'h23',
                        timeZone: release.timezone,
                      }),
                      offset: getTimezoneOffset(release.timezone, new Date(release.scheduledAt)),
                    }
                  )}
                </Typography>
              )}
              {canDeleteAction ? (
                <ReleaseActionMenu.Root hasTriggerBorder>
                  <ReleaseActionMenu.EditReleaseItem releaseId={release.id} />
                  {/* An entry a plugin flags can't be removed, as on the release details page */}
                  {release.actions[0].readOnly !== true && (
                    <ReleaseActionMenu.DeleteReleaseActionItem
                      releaseId={release.id}
                      actionId={release.actions[0].id}
                    />
                  )}
                </ReleaseActionMenu.Root>
              ) : null}
            </Flex>
          </Flex>
        ))}
      </Flex>
    ),
  };
};

export { Panel };
