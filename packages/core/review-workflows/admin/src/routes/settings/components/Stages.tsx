import * as React from 'react';

import {
  useField,
  useForm,
  useTracking,
  ConfirmDialog,
  useNotification,
  InputRenderer as AdminInputRenderer,
  type FormErrors,
  type InputProps,
} from '@strapi/admin/strapi-admin';
import {
  Box,
  Flex,
  MultiSelectOption,
  Accordion,
  Grid,
  IconButton,
  MultiSelect,
  MultiSelectGroup,
  TextInput,
  VisuallyHidden,
  useComposedRefs,
  Menu,
  Field,
  Dialog,
  Divider,
  Typography,
  lightTheme,
} from '@strapi/design-system';
import { Check, Duplicate, Drag, More, EyeStriked } from '@strapi/icons';
import { getEmptyImage } from 'react-dnd-html5-backend';
import { useIntl } from 'react-intl';
import { styled } from 'styled-components';

import { Stage as IStage, StagePermission } from '../../../../../shared/contracts/review-workflows';
import { useGetAdminRolesQuery } from '../../../services/admin';
import { AVAILABLE_COLORS, getStageColorByHex } from '../../../utils/colors';
import { DRAG_DROP_TYPES } from '../constants';
import { useDragAndDrop } from '../hooks/useDragAndDrop';

import { AddStage } from './AddStage';

interface WorkflowStage extends Pick<
  IStage,
  'id' | 'name' | 'fromPermissions' | 'toPermissions' | 'color'
> {
  __temp_key__: string;
}

type WorkflowFormValues = {
  stages: WorkflowStage[];
};

/* -------------------------------------------------------------------------------------------------
 * Stages
 * -----------------------------------------------------------------------------------------------*/
interface StagesProps {
  canDelete?: boolean;
  canUpdate?: boolean;
  isCreating?: boolean;
}

const Stages = ({ canDelete = true, canUpdate = true }: StagesProps) => {
  const { formatMessage } = useIntl();
  const { trackUsage } = useTracking();
  const addFieldRow = useForm('Stages', (state) => state.addFieldRow);
  const { value: stages = [] } = useField<WorkflowStage[]>('stages');

  return (
    <Flex direction="column" gap={6} width="100%">
      <Box position="relative" width="100%">
        <Background
          background="neutral200"
          height="100%"
          left="50%"
          position="absolute"
          top="0"
          width={2}
        />

        <Flex direction="column" alignItems="stretch" gap={6} position="relative" tag="ol">
          {stages.map((stage, index) => {
            return (
              <Box key={stage.__temp_key__} tag="li">
                <Stage
                  index={index}
                  canDelete={stages.length > 1 && canDelete}
                  canReorder={stages.length > 1}
                  canUpdate={canUpdate}
                  stagesCount={stages.length}
                  defaultOpen={!stage.id}
                  {...stage}
                />
              </Box>
            );
          })}
        </Flex>
      </Box>

      {canUpdate && (
        <AddStage
          type="button"
          onClick={() => {
            addFieldRow('stages', { name: '' });
            trackUsage('willCreateStage');
          }}
        >
          {formatMessage({
            id: 'Settings.review-workflows.stage.add',
            defaultMessage: 'Add stage',
          })}
        </AddStage>
      )}
    </Flex>
  );
};

const Background = styled(Box)`
  transform: translateX(-50%);
`;

/* -------------------------------------------------------------------------------------------------
 * Stage
 * -----------------------------------------------------------------------------------------------*/
interface StageProps extends WorkflowStage {
  canDelete?: boolean;
  canReorder?: boolean;
  canUpdate?: boolean;
  index: number;
  stagesCount: number;
  defaultOpen?: boolean;
}

const Stage = ({
  index,
  canDelete = false,
  canReorder = false,
  canUpdate = false,
  stagesCount,
  name,
  fromPermissions,
  toPermissions,
  color,
  defaultOpen,
}: StageProps) => {
  const [liveText, setLiveText] = React.useState<string>();
  const { formatMessage } = useIntl();
  const { trackUsage } = useTracking();
  const stageErrors = useForm(
    'Stages',
    (state) => (state.errors as FormErrors<WorkflowFormValues>).stages
  );
  const stageError = Array.isArray(stageErrors) ? stageErrors[index] : undefined;
  const error = typeof stageError === 'object' && stageError !== null ? stageError : undefined;
  const addFieldRow = useForm('Stage', (state) => state.addFieldRow);
  const moveFieldRow = useForm('Stage', (state) => state.moveFieldRow);
  const removeFieldRow = useForm('Stage', (state) => state.removeFieldRow);

  const getItemPos = (index: number) => `${index + 1} of ${stagesCount}`;

  const handleGrabStage = (index: number) => {
    setLiveText(
      formatMessage(
        {
          id: 'dnd.grab-item',
          defaultMessage: `{item}, grabbed. Current position in list: {position}. Press up and down arrow to change position, Spacebar to drop, Escape to cancel.`,
        },
        {
          item: name,
          position: getItemPos(index),
        }
      )
    );
  };

  const handleDropStage = (index: number) => {
    setLiveText(
      formatMessage(
        {
          id: 'dnd.drop-item',
          defaultMessage: `{item}, dropped. Final position in list: {position}.`,
        },
        {
          item: name,
          position: getItemPos(index),
        }
      )
    );
  };

  const handleCancelDragStage = () => {
    setLiveText(
      formatMessage(
        {
          id: 'dnd.cancel-item',
          defaultMessage: '{item}, dropped. Re-order cancelled.',
        },
        {
          item: name,
        }
      )
    );
  };

  const handleMoveStage = (newIndex: number, oldIndex: number) => {
    setLiveText(
      formatMessage(
        {
          id: 'dnd.reorder',
          defaultMessage: '{item}, moved. New position in list: {position}.',
        },
        {
          item: name,
          position: getItemPos(newIndex),
        }
      )
    );

    moveFieldRow('stages', oldIndex, newIndex);
  };

  const [{ handlerId, isDragging, handleKeyDown }, stageRef, dropRef, dragRef, dragPreviewRef] =
    useDragAndDrop(canReorder, {
      index,
      item: {
        index,
        name,
      },
      onGrabItem: handleGrabStage,
      onDropItem: handleDropStage,
      onMoveItem: handleMoveStage,
      onCancel: handleCancelDragStage,
      type: DRAG_DROP_TYPES.STAGE,
    });

  // @ts-expect-error – the stageRef is incorrectly typed.
  const composedRef = useComposedRefs<HTMLDivElement>(stageRef, dropRef);

  React.useEffect(() => {
    dragPreviewRef(getEmptyImage(), { captureDraggingState: false });
  }, [dragPreviewRef, index]);

  const handleCloneClick = () => {
    addFieldRow('stages', { name, color, fromPermissions, toPermissions });
  };

  const id = React.useId();

  return (
    <Box ref={composedRef} shadow="tableShadow">
      {liveText && <VisuallyHidden aria-live="assertive">{liveText}</VisuallyHidden>}

      {isDragging ? (
        <Box
          background="primary100"
          borderStyle="dashed"
          borderColor="primary600"
          borderWidth="1px"
          display="block"
          hasRadius
          padding={6}
        />
      ) : (
        <AccordionRoot
          onValueChange={(value) => {
            if (value) {
              trackUsage('willEditStage');
            }
          }}
          defaultValue={defaultOpen ? id : undefined}
          $error={Object.values(error ?? {}).length > 0}
        >
          <Accordion.Item value={id}>
            <Accordion.Header>
              <Accordion.Trigger>
                <Flex tag="span" gap={2} alignItems="center">
                  <StageColorDot color={color} />
                  {name}
                </Flex>
              </Accordion.Trigger>
              <Accordion.Actions>
                {canDelete || canUpdate ? (
                  <>
                    <Menu.Root>
                      <ContextMenuTrigger size="S" endIcon={null} paddingLeft={2} paddingRight={2}>
                        <More aria-hidden focusable={false} />
                        <VisuallyHidden tag="span">
                          {formatMessage({
                            id: '[tbdb].components.DynamicZone.more-actions',
                            defaultMessage: 'More actions',
                          })}
                        </VisuallyHidden>
                      </ContextMenuTrigger>
                      {/* z-index needs to be as big as the one defined for the wrapper in Stages, otherwise the menu
                       * disappears behind the accordion
                       */}
                      <Menu.Content popoverPlacement="bottom-end" zIndex={2}>
                        <Menu.SubRoot>
                          {canUpdate && (
                            <Menu.Item onClick={handleCloneClick}>
                              {formatMessage({
                                id: 'Settings.review-workflows.stage.delete',
                                defaultMessage: 'Duplicate stage',
                              })}
                            </Menu.Item>
                          )}

                          {canDelete && (
                            <Menu.Item
                              onClick={() => removeFieldRow('stages', index)}
                              variant="danger"
                            >
                              {formatMessage({
                                id: 'Settings.review-workflows.stage.delete',
                                defaultMessage: 'Delete',
                              })}
                            </Menu.Item>
                          )}
                        </Menu.SubRoot>
                      </Menu.Content>
                    </Menu.Root>

                    {canUpdate && (
                      <IconButton
                        background="transparent"
                        hasRadius
                        variant="ghost"
                        data-handler-id={handlerId}
                        ref={dragRef}
                        label={formatMessage({
                          id: 'Settings.review-workflows.stage.drag',
                          defaultMessage: 'Drag',
                        })}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={handleKeyDown}
                      >
                        <Drag />
                      </IconButton>
                    )}
                  </>
                ) : null}
              </Accordion.Actions>
            </Accordion.Header>
            <Accordion.Content>
              <Flex direction="column" alignItems="stretch" gap={6} padding={6}>
                <InputRenderer
                  disabled={!canUpdate}
                  label={formatMessage({
                    id: 'Settings.review-workflows.stage.name.label',
                    defaultMessage: 'Stage name',
                  })}
                  name={`stages.${index}.name`}
                  required
                  type="string"
                />
                <ColorSelector
                  disabled={!canUpdate}
                  label={formatMessage({
                    id: 'review-workflows.stage.color',
                    defaultMessage: 'Color',
                  })}
                  name={`stages.${index}.color`}
                  required
                  type="color"
                />

                <Divider />

                <Flex direction="column" alignItems="stretch" gap={2}>
                  <Flex direction="column" alignItems="stretch" gap={1}>
                    <Typography variant="delta" tag="h4">
                      {formatMessage({
                        id: 'Settings.review-workflows.stage.permissions.section.title',
                        defaultMessage: 'Permissions',
                      })}
                    </Typography>
                    <Typography variant="pi" textColor="neutral600">
                      {formatMessage({
                        id: 'Settings.review-workflows.stage.permissions.section.hint',
                        defaultMessage:
                          'Limit the roles that can move entries to and out of this stage. Leave empty to allow Super Admins only.',
                      })}
                    </Typography>
                  </Flex>
                  <Grid.Root gap={4} marginTop={3}>
                    {[
                      {
                        name: `stages.${index}.toPermissions`,
                        label: formatMessage({
                          id: 'Settings.review-workflows.stage.toPermissions.label',
                          defaultMessage: 'To this stage',
                        }),
                        accessibleLabel: formatMessage({
                          id: 'Settings.review-workflows.stage.toPermissions.accessibleLabel',
                          defaultMessage: 'Roles that can move entries to this stage',
                        }),
                        placeholder: formatMessage({
                          id: 'Settings.review-workflows.stage.toPermissions.placeholder',
                          defaultMessage: 'Select roles',
                        }),
                      },
                      {
                        name: `stages.${index}.fromPermissions`,
                        label: formatMessage({
                          id: 'Settings.review-workflows.stage.permissions.label',
                          defaultMessage: 'Out of this stage',
                        }),
                        accessibleLabel: formatMessage({
                          id: 'Settings.review-workflows.stage.permissions.accessibleLabel',
                          defaultMessage: 'Roles that can move entries out of this stage',
                        }),
                        placeholder: formatMessage({
                          id: 'Settings.review-workflows.stage.permissions.placeholder',
                          defaultMessage: 'Select roles',
                        }),
                      },
                    ].map((field) => (
                      <Grid.Item
                        key={field.name}
                        col={6}
                        xs={12}
                        direction="column"
                        alignItems="stretch"
                      >
                        <PermissionsField disabled={!canUpdate} {...field} />
                      </Grid.Item>
                    ))}
                  </Grid.Root>
                </Flex>
              </Flex>
            </Accordion.Content>
          </Accordion.Item>
        </AccordionRoot>
      )}
    </Box>
  );
};

const AccordionRoot = styled(Accordion.Root)<{ $error?: boolean }>`
  border: 1px solid
    ${({ theme, $error }) => ($error ? theme.colors.danger600 : theme.colors.neutral200)};
`;

// Removing the font-size from the child-span aligns the
// more icon vertically
const ContextMenuTrigger = styled(Menu.Trigger)`
  :hover,
  :focus {
    background-color: ${({ theme }) => theme.colors.neutral100};
  }

  > span {
    font-size: 0;
  }
`;

/* -------------------------------------------------------------------------------------------------
 * InputRenderer
 * -----------------------------------------------------------------------------------------------*/

type InputRendererProps = InputProps | ColorSelectorProps;

const InputRenderer = (props: InputRendererProps) => {
  switch (props.type) {
    case 'color':
      return <ColorSelector {...props} />;
    default:
      return <AdminInputRenderer {...props} />;
  }
};

/* -------------------------------------------------------------------------------------------------
 * ColorSelector
 * -----------------------------------------------------------------------------------------------*/

interface ColorSelectorProps extends Omit<
  Extract<InputProps, { type: 'enumeration' }>,
  'type' | 'options'
> {
  type: 'color';
}

const ColorSelector = ({ disabled, label, name, required }: ColorSelectorProps) => {
  const { formatMessage } = useIntl();
  const { value, error, onChange } = useField<string>(name);
  const radioName = React.useId();
  const errorId = `${radioName}-error`;

  const selected = getStageColorByHex(value);

  return (
    <SwatchFieldset
      role="radiogroup"
      aria-invalid={Boolean(error)}
      aria-describedby={error ? errorId : undefined}
      aria-required={required}
      disabled={disabled}
    >
      <Flex tag="legend" gap={2} paddingBottom={2}>
        <Typography variant="pi" fontWeight="bold" textColor="neutral800">
          {label}
        </Typography>
        {selected && (
          <Typography variant="pi" textColor="neutral600" aria-hidden>
            {formatMessage(
              { id: 'Settings.review-workflows.stage.color.name', defaultMessage: '{name}' },
              { name: selected.name }
            )}
          </Typography>
        )}
      </Flex>
      <SwatchList wrap="wrap">
        {AVAILABLE_COLORS.map(({ hex, name: colorName }) => {
          const { themeColorName } = getStageColorByHex(hex) ?? {};
          const isSelected = value?.toUpperCase() === hex;
          const colorLabel = formatMessage(
            { id: 'Settings.review-workflows.stage.color.name', defaultMessage: '{name}' },
            { name: colorName }
          );

          return (
            <Swatch key={hex} title={colorLabel}>
              <input
                type="radio"
                name={radioName}
                value={hex}
                checked={isSelected}
                disabled={disabled}
                onChange={() => onChange(name, hex)}
              />
              <SwatchDot
                $color={hex}
                $isLight={isLightStageColor(themeColorName)}
                $hasBorder={themeColorName === 'neutral0'}
              >
                {isSelected && <Check aria-hidden width="1.2rem" height="1.2rem" />}
              </SwatchDot>
              <VisuallyHidden>{colorLabel}</VisuallyHidden>
            </Swatch>
          );
        })}
      </SwatchList>
      {error && (
        <Typography id={errorId} variant="pi" textColor="danger600" paddingTop={2}>
          {error}
        </Typography>
      )}
    </SwatchFieldset>
  );
};

const isLightStageColor = (themeColorName?: string | null) =>
  !!themeColorName && (themeColorName.endsWith('200') || themeColorName === 'neutral0');

const SwatchFieldset = styled.fieldset`
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
`;

const SwatchList = styled(Flex)`
  margin: -0.6rem;
`;

const SwatchDot = styled.span<{ $color: string; $isLight: boolean; $hasBorder: boolean }>`
  display: flex;
  align-items: center;
  justify-content: center;
  width: 2.8rem;
  height: 2.8rem;
  border-radius: 50%;
  border: 1px solid
    ${({ $hasBorder, theme }) => ($hasBorder ? theme.colors.neutral200 : 'transparent')};
  background: ${({ $color }) => $color};
  /* Swatches keep their light theme colors in dark mode, so the check uses fixed light theme colors
     too: the theme's neutrals swap in dark mode and would lose contrast. */
  color: ${({ $isLight }) =>
    $isLight ? lightTheme.colors.neutral800 : lightTheme.colors.neutral0};
`;

const Swatch = styled.label`
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 4rem;
  height: 4rem;
  border-radius: 50%;
  cursor: pointer;

  @media (prefers-reduced-motion: no-preference) {
    transition: ${({ theme }) => theme.transitions.backgroundColor};
  }

  &:not(:has(input:disabled)):hover {
    background-color: ${({ theme }) => theme.colors.neutral100};
  }

  &:not(:has(input:disabled)):active {
    background-color: ${({ theme }) => theme.colors.neutral150};
  }

  input {
    position: absolute;
    inset: 0;
    margin: 0;
    opacity: 0;
    cursor: inherit;
  }

  &:has(input:focus-visible) ${SwatchDot} {
    outline: 2px solid ${({ theme }) => theme.colors.primary600};
    outline-offset: 2px;
  }

  &:has(input:disabled) {
    cursor: not-allowed;
    opacity: 0.5;
  }
`;

/* -------------------------------------------------------------------------------------------------
 * StageColorDot
 * -----------------------------------------------------------------------------------------------*/

const StageColorDot = ({ color }: { color?: string }) => {
  const { themeColorName } = getStageColorByHex(color) ?? {};

  return (
    <Flex
      tag="span"
      aria-hidden
      height="1rem"
      width="1rem"
      shrink={0}
      borderRadius="50%"
      background={color}
      borderColor={themeColorName === 'neutral0' ? 'neutral150' : 'transparent'}
    />
  );
};

/* -------------------------------------------------------------------------------------------------
 * PermissionsField
 * -----------------------------------------------------------------------------------------------*/

/**
 * Shows the short label, and gives screen readers the full wording.
 */
const PermissionLabel = ({
  label,
  accessibleLabel,
}: Pick<PermissionsFieldProps, 'label' | 'accessibleLabel'>) => (
  <>
    <span aria-hidden>{label}</span>
    <VisuallyHidden>{accessibleLabel}</VisuallyHidden>
  </>
);
interface PermissionsFieldProps {
  disabled?: boolean;
  name: string;
  placeholder?: string;
  label: string;
  accessibleLabel: string;
}

const PermissionsField = ({
  label,
  accessibleLabel,
  disabled,
  name,
  placeholder,
}: PermissionsFieldProps) => {
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const [isApplyAllConfirmationOpen, setIsApplyAllConfirmationOpen] = React.useState(false);
  const { value = [], error, onChange } = useField<StagePermission[]>(name);
  const allStages = useForm(
    'PermissionsField',
    (state) => (state.values as Partial<WorkflowFormValues>).stages ?? []
  );
  const onFormValueChange = useForm('PermissionsField', (state) => state.onChange);

  // Derive the field key (e.g. "fromPermissions" or "toPermissions") from the full field name
  const fieldKey = name.split('.').pop() as keyof WorkflowStage;
  const rolesErrorCount = React.useRef(0);

  const { data: roles = [], isLoading, error: getRolesError } = useGetAdminRolesQuery();

  // Super admins always have permissions to do everything and therefore
  // there is no point for this role to show up in the role combobox
  const filteredRoles = roles?.filter((role) => role.code !== 'strapi-super-admin') ?? [];

  React.useEffect(() => {
    if (
      !isLoading &&
      getRolesError &&
      'status' in getRolesError &&
      getRolesError.status == 403 &&
      rolesErrorCount.current === 0
    ) {
      rolesErrorCount.current = 1;

      toggleNotification({
        blockTransition: true,
        type: 'danger',
        message: formatMessage({
          id: 'review-workflows.stage.permissions.noPermissions.description',
          defaultMessage: 'You don’t have the permission to see roles. Contact your administrator.',
        }),
      });
    }
  }, [formatMessage, isLoading, roles, toggleNotification, getRolesError]);

  if (!isLoading && filteredRoles.length === 0) {
    return (
      <Field.Root
        name={name}
        hint={formatMessage({
          id: 'Settings.review-workflows.stage.permissions.noPermissions.description',
          defaultMessage: 'You don’t have the permission to see roles',
        })}
      >
        <Field.Label>
          <PermissionLabel label={label} accessibleLabel={accessibleLabel} />
        </Field.Label>
        <TextInput
          disabled
          placeholder={formatMessage({
            id: 'components.NotAllowedInput.text',
            defaultMessage: 'No permissions to see this field',
          })}
          startAction={<EyeStriked fill="neutral600" />}
          type="text"
          value=""
        />
        <Field.Hint />
      </Field.Root>
    );
  }

  return (
    <>
      <Flex alignItems="flex-end" gap={3}>
        <PermissionWrapper grow={1}>
          <Field.Root error={error} name={name}>
            <Field.Label>
              <PermissionLabel label={label} accessibleLabel={accessibleLabel} />
            </Field.Label>

            <MultiSelect
              disabled={disabled}
              onChange={(values) => {
                // Because the select components expects strings for values, but
                // the yup schema validates we are sending full permission objects to the API,
                // we must coerce the string value back to an object
                const permissions = values.map((value) => ({
                  role: parseInt(value, 10),
                  action: 'admin::review-workflows.stage.transition',
                }));

                onChange(name, permissions);
              }}
              placeholder={placeholder}
              // The Select component expects strings for values
              value={value.map((permission) => `${permission.role}`)}
              withTags
            >
              <MultiSelectGroup
                label={formatMessage({
                  id: 'Settings.review-workflows.stage.permissions.allRoles.label',
                  defaultMessage: 'All roles',
                })}
                values={filteredRoles.map((r) => `${r.id}`)}
              >
                {filteredRoles.map((role) => {
                  return (
                    <NestedOption key={role.id} value={`${role.id}`}>
                      {role.name}
                    </NestedOption>
                  );
                })}
              </MultiSelectGroup>
            </MultiSelect>
            <Field.Error />
          </Field.Root>
        </PermissionWrapper>
        <Dialog.Root open={isApplyAllConfirmationOpen} onOpenChange={setIsApplyAllConfirmationOpen}>
          <Dialog.Trigger>
            <IconButton
              disabled={disabled}
              label={formatMessage({
                id: 'Settings.review-workflows.stage.permissions.apply.label',
                defaultMessage: 'Apply to all stages',
              })}
              size="L"
            >
              <Duplicate />
            </IconButton>
          </Dialog.Trigger>
          <ConfirmDialog
            onConfirm={() => {
              onFormValueChange(
                'stages',
                allStages.map((stage) => ({
                  ...stage,
                  [fieldKey]: value,
                }))
              );

              setIsApplyAllConfirmationOpen(false);
              toggleNotification({
                type: 'success',
                message: formatMessage({
                  id: 'Settings.review-workflows.page.edit.confirm.stages.permissions.copy.success',
                  defaultMessage: 'Roles applied to all stages.',
                }),
              });
            }}
            variant="default"
          >
            {formatMessage(
              fieldKey === 'toPermissions'
                ? {
                    id: 'Settings.review-workflows.page.edit.confirm.stages.toPermissions.copy',
                    defaultMessage:
                      'The roles that can move entries to this stage will be applied to all other stages.',
                  }
                : {
                    id: 'Settings.review-workflows.page.edit.confirm.stages.permissions.copy',
                    defaultMessage:
                      'The roles that can move entries out of this stage will be applied to all other stages.',
                  }
            )}
          </ConfirmDialog>
        </Dialog.Root>
      </Flex>
    </>
  );
};

const NestedOption = styled(MultiSelectOption)`
  padding-left: ${({ theme }) => theme.spaces[7]};
`;

// Grow the size of the permission Select
const PermissionWrapper = styled(Flex)`
  > * {
    flex-grow: 1;
  }
`;

export { Stages };
export type { StagesProps, WorkflowStage };
