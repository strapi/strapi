import * as React from 'react';

import { useNotification, useAPIErrorHandler, useQueryParams } from '@strapi/admin/strapi-admin';
import { useLicenseLimits } from '@strapi/admin/strapi-admin/ee';
import { unstable_useDocument } from '@strapi/content-manager/strapi-admin';
import {
  SingleSelect,
  type SingleSelectProps,
  SingleSelectOption,
  Field,
  Flex,
  Loader,
  Typography,
  VisuallyHidden,
  Tooltip,
} from '@strapi/design-system';
import { useIntl } from 'react-intl';
import { useParams } from 'react-router-dom';
import { styled } from 'styled-components';

import { GetStages, Stage } from '../../../../../../../shared/contracts/review-workflows';
import { InjectionZone } from '../../../../../components/InjectionZone';
import { LimitsModal, LimitsModalProps } from '../../../../../components/LimitsModal';
import { CHARGEBEE_STAGES_PER_WORKFLOW_ENTITLEMENT_NAME } from '../../../../../constants';
import { useGetStagesQuery, useUpdateStageMutation } from '../../../../../services/content-manager';
import { buildValidParams } from '../../../../../utils/api';
import { getStageColorByHex } from '../../../../../utils/colors';

import { STAGE_ATTRIBUTE_NAME } from './constants';

import type { Data } from '@strapi/types';

/* -------------------------------------------------------------------------------------------------
 * LimitModals
 * -----------------------------------------------------------------------------------------------*/

const StageLimitModal = ({ open, onOpenChange }: LimitsModalProps) => {
  const { formatMessage } = useIntl();

  return (
    <LimitsModal.Root open={open} onOpenChange={onOpenChange}>
      <LimitsModal.Title>
        {formatMessage({
          id: 'review-workflows.stages.limit.title',
          defaultMessage: 'You have reached the limit of stages for this workflow in your plan',
        })}
      </LimitsModal.Title>

      <LimitsModal.Body>
        {formatMessage({
          id: 'review-workflows.stages.limit.body',
          defaultMessage: 'Try deleting some stages or contact Sales to enable more stages.',
        })}
      </LimitsModal.Body>
    </LimitsModal.Root>
  );
};

/* -------------------------------------------------------------------------------------------------
 * StageSelect
 * -----------------------------------------------------------------------------------------------*/

const Select = ({
  stages,
  activeWorkflowStage,
  isLoading,
  ...props
}: SingleSelectProps & {
  stages: GetStages.Response['data'];
  activeWorkflowStage: Stage;
  isLoading: boolean;
}) => {
  const { formatMessage } = useIntl();
  const { themeColorName } = getStageColorByHex(activeWorkflowStage?.color) ?? {};

  return (
    <SingleSelect
      disabled={stages.length === 0}
      placeholder={formatMessage({
        id: 'review-workflows.stage.placeholder',
        defaultMessage: 'Select…',
      })}
      startIcon={
        activeWorkflowStage && (
          <Flex
            tag="span"
            height={2}
            background={activeWorkflowStage?.color}
            borderColor={themeColorName === 'neutral0' ? 'neutral150' : undefined}
            hasRadius
            shrink={0}
            width={2}
            marginRight="-3px"
          />
        )
      }
      // @ts-expect-error – `customizeContent` is not correctly typed in the DS.
      customizeContent={() => {
        return (
          <Flex tag="span" justifyContent="space-between" alignItems="center" width="100%">
            <Typography textColor="neutral800" ellipsis lineHeight="inherit">
              {activeWorkflowStage?.name ?? ''}
            </Typography>
            {isLoading ? <Loader small style={{ display: 'flex' }} data-testid="loader" /> : null}
          </Flex>
        );
      }}
      {...props}
    >
      {stages.map((stage) => {
        const { id, color, name, canTransitionTo } = stage;
        const { themeColorName } = getStageColorByHex(color) ?? {};

        return (
          <StageOption
            key={id}
            // The user has no role that can move entries to this stage: the server refuses the move
            disabled={!canTransitionTo}
            startIcon={
              <Flex
                height={2}
                background={color}
                borderColor={themeColorName === 'neutral0' ? 'neutral150' : undefined}
                hasRadius
                shrink={0}
                width={2}
              />
            }
            value={id}
            textValue={name}
          >
            <Flex tag="span" justifyContent="space-between" gap={2}>
              <Typography textColor={canTransitionTo ? undefined : 'neutral500'}>{name}</Typography>
              <InjectionZone area="entry.stageOption" stage={stage} />
            </Flex>
          </StageOption>
        );
      })}
    </SingleSelect>
  );
};

// The design system styles a disabled option like the others, hover included
const StageOption = styled(SingleSelectOption)`
  &[data-disabled]:hover {
    background-color: ${({ theme }) => theme.colors.neutral0};
    cursor: not-allowed;
  }
`;

export const StageSelect = ({ isCompact }: { isCompact?: boolean }) => {
  const {
    collectionType = '',
    slug: model = '',
    id = '',
  } = useParams<{
    collectionType: string;
    slug: string;
    id: string;
  }>();
  const { formatMessage, formatList } = useIntl();
  const { _unstableFormatAPIError: formatAPIError } = useAPIErrorHandler();
  const { toggleNotification } = useNotification();
  const [{ query }] = useQueryParams();
  const params = React.useMemo(() => buildValidParams(query), [query]);
  const { document, isLoading: isLoadingDocument } = unstable_useDocument(
    {
      collectionType,
      model,
      documentId: id,
      params,
    },
    {
      skip: !id && collectionType !== 'single-types',
    }
  );

  // Fall back to the URL `id` so the stages endpoint is still queried when the
  // selected locale has no entry yet. The backend returns workflow metadata
  // even when the entity for `documentId + locale` does not exist.
  const stagesDocumentId = document?.documentId ?? id;

  const { data, isLoading: isLoadingStages } = useGetStagesQuery(
    {
      slug: collectionType,
      model: model,
      id: stagesDocumentId,
      params,
    },
    {
      skip: !stagesDocumentId || stagesDocumentId === 'create',
    }
  );

  const { meta, stages = [] } = data ?? {};
  const openStages = stages.filter(({ canTransitionTo }) => canTransitionTo);

  const { getFeature } = useLicenseLimits();
  const [showLimitModal, setShowLimitModal] = React.useState<'stage' | null>(null);

  const limits = getFeature<string>('review-workflows') ?? {};

  const activeWorkflowStage = document ? document[STAGE_ATTRIBUTE_NAME] : null;

  const [updateStage, { error }] = useUpdateStageMutation();

  const handleChange = async (stageId: Data.ID) => {
    try {
      /**
       * The workflow limit is enforced only when a workflow is created, so an instance above it
       * can still change the stage of its entries.
       *
       * If the current license has a limit:
       * check if the total count of stages exceeds that limit and display
       * the limits modal.
       *
       * If the current license does not have a limit (e.g. offline license):
       * do nothing (for now).
       *
       */
      if (
        limits?.[CHARGEBEE_STAGES_PER_WORKFLOW_ENTITLEMENT_NAME] &&
        parseInt(limits[CHARGEBEE_STAGES_PER_WORKFLOW_ENTITLEMENT_NAME], 10) < openStages.length
      ) {
        setShowLimitModal('stage');
      } else {
        if (document?.documentId) {
          const res = await updateStage({
            model,
            id: document.documentId,
            slug: collectionType,
            params,
            data: { id: stageId },
          });

          if ('data' in res) {
            toggleNotification({
              type: 'success',
              message: formatMessage({
                id: 'review-workflows.stage.notification.saved',
                defaultMessage: 'Review stage updated.',
              }),
            });
          }

          if (isCompact && 'error' in res) {
            toggleNotification({
              type: 'danger',
              message: formatAPIError(res.error),
            });
          }
        }
      }
    } catch {
      toggleNotification({
        type: 'danger',
        message: formatMessage({
          id: 'review-workflows.stage.notification.error',
          defaultMessage: 'Could not update the review stage.',
        }),
      });
    }
  };

  const isLoading = isLoadingStages || isLoadingDocument;

  const reviewStageLabel = formatMessage({
    id: 'review-workflows.stage.label',
    defaultMessage: 'Review stage',
  });

  // The Edit View renders the Review Workflows panel even when the user
  // switches to a locale that has not been saved yet. In that case the
  // document for the selected locale does not exist and we cannot transition
  // any stage until the entry is first saved, so surface a dedicated hint
  // rather than the misleading "no permission" message.
  const hasDocumentForLocale = Boolean(document?.documentId);
  const totalWorkflowStages = meta?.stageCount ?? 0;
  const canTransition = meta?.canTransition ?? true;

  let reviewStageHint: string | undefined;
  if (!isLoading) {
    if (!hasDocumentForLocale) {
      reviewStageHint = formatMessage({
        id: 'review-workflows.stages.save-first',
        defaultMessage: 'Save this entry to set a review stage.',
      });
    } else if (openStages.length === 0) {
      // With other stages listed but all disabled, the list still opens to show them
      if (stages.length === 0 && canTransition && totalWorkflowStages === 1) {
        reviewStageHint = formatMessage({
          id: 'review-workflows.stages.single-stage',
          defaultMessage:
            'This workflow has only one stage. Add stages to move entries between them.',
        });
      } else {
        reviewStageHint = formatMessage({
          id: 'review-workflows.stages.no-transition',
          defaultMessage: 'You do not have permission to change the review stage.',
        });
      }
    } else if (openStages.length < stages.length) {
      // Named here as well: keyboard and screen reader users never reach a disabled option
      reviewStageHint = formatMessage(
        {
          id: 'review-workflows.stages.some-locked',
          defaultMessage: 'You do not have a role that can move entries to {stages}.',
        },
        {
          stages: formatList(
            stages.filter(({ canTransitionTo }) => !canTransitionTo).map(({ name }) => name),
            { type: 'conjunction' }
          ),
        }
      );
    }
  }

  if (isCompact) {
    return (
      <>
        <Tooltip label={reviewStageHint}>
          <Field.Root name={STAGE_ATTRIBUTE_NAME} id={STAGE_ATTRIBUTE_NAME}>
            <>
              <VisuallyHidden>
                <Field.Label>{reviewStageLabel}</Field.Label>
              </VisuallyHidden>
              <Select
                stages={stages}
                activeWorkflowStage={activeWorkflowStage}
                isLoading={isLoading}
                size="S"
                disabled={stages.length === 0}
                value={activeWorkflowStage?.id}
                onChange={handleChange}
                placeholder={formatMessage({
                  id: 'review-workflows.stage.placeholder',
                  defaultMessage: 'Select…',
                })}
              />
            </>
          </Field.Root>
        </Tooltip>
        <StageLimitModal
          open={showLimitModal === 'stage'}
          onOpenChange={() => setShowLimitModal(null)}
        />
      </>
    );
  }

  return (
    <>
      <Field.Root
        hint={reviewStageHint}
        error={(error && formatAPIError(error)) || undefined}
        name={STAGE_ATTRIBUTE_NAME}
        id={STAGE_ATTRIBUTE_NAME}
      >
        <Field.Label>{reviewStageLabel}</Field.Label>
        <Select
          stages={stages}
          activeWorkflowStage={activeWorkflowStage}
          isLoading={isLoading}
          disabled={stages.length === 0}
          value={activeWorkflowStage?.id}
          onChange={handleChange}
          placeholder={formatMessage({
            id: 'review-workflows.stage.placeholder',
            defaultMessage: 'Select…',
          })}
        />
        <Field.Hint />
        <Field.Error />
      </Field.Root>
      <StageLimitModal
        open={showLimitModal === 'stage'}
        onOpenChange={() => setShowLimitModal(null)}
      />
    </>
  );
};
