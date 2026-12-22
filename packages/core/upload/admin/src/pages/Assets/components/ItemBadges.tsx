import { isValidElement, type ReactElement } from 'react';

import {
  Avatar,
  AvatarFallback,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@strapi/design-system/next';
import * as z from 'zod/v4';

import type { File } from '../../../../../shared/contracts/files';
import type { Folder } from '../../../../../shared/contracts/folders';

export type ItemBadgeProps = { kind: 'file'; item: File } | { kind: 'folder'; item: Folder };

/** `CSS.supports` accepts these, but the keywords name no visible color and `var()` may not resolve */
const NOT_A_COLOR =
  /^(inherit|initial|unset|revert|revert-layer|currentcolor|transparent)$|\b(var|env)\(/i;

/** Accepts the value where the browser cannot check it */
const isColor = (value: string) =>
  !NOT_A_COLOR.test(value.trim()) &&
  (typeof CSS === 'undefined' ||
    typeof CSS.supports !== 'function' ||
    CSS.supports('color', value));

// Counts an emoji of several code points as one character
const segmenter = new Intl.Segmenter();

const isShortText = (value: string) => {
  const { length } = [...segmenter.segment(value)];

  return length === 1 || length === 2;
};

const labelSchema = z.string().trim().min(1);
const absentSchema = z.undefined().optional();

const descriptionSchema = z.union([
  z.object({
    label: labelSchema,
    text: z.string().trim().refine(isShortText),
    color: z.string().refine(isColor),
    icon: absentSchema,
  }),
  z.object({
    label: labelSchema,
    icon: z.custom<ReactElement>((value) => isValidElement(value)),
    text: absentSchema,
    color: absentSchema,
  }),
]);

/**
 * Either a `text` with a `color`, or an `icon`
 * - `label`: the tooltip and accessible name
 * - `text`: 1 or 2 visible characters, drawn in white
 * - `color`: the background, a CSS color with a contrast of at least 4.5:1 for white text
 * - `icon`: a decorative React element
 */
export type ItemBadgeDescription = z.infer<typeof descriptionSchema>;

interface ItemBadgeOptions {
  pluginId: string;
  /** Runs as a hook for each file and folder, so it can call other hooks */
  useBadge: (props: ItemBadgeProps) => ItemBadgeDescription | null;
}

let badges: Array<ItemBadgeOptions & { key: number }> = [];
let nextKey = 0;

/**
 * Registers a badge that plugins show next to the name of each file and folder in the grid view
 * Registering the same pluginId again replaces the badge; the returned function removes it
 */
export const addItemBadge = ({ pluginId, useBadge }: ItemBadgeOptions): (() => void) => {
  // A key per call remounts a replaced badge: the new useBadge can call other hooks than the old one
  const entry = { pluginId, useBadge, key: nextKey++ };
  badges = badges.some((badge) => badge.pluginId === pluginId)
    ? badges.map((badge) => (badge.pluginId === pluginId ? entry : badge))
    : [...badges, entry];

  return () => {
    badges = badges.filter((badge) => badge !== entry);
  };
};

// TODO: remove when the picker moves to the /next Dialog. Accepted workaround: the /next Tooltip sits
// in the v2 Radix picker modal, which cannot see that Escape must close only the tooltip first
export const isItemBadgeTooltipOpen = () =>
  document.querySelector('[data-item-badge-tooltip][data-open]') !== null;

const warnedPluginIds = new Set<string>();

interface ItemBadgeComponentProps extends Pick<ItemBadgeOptions, 'pluginId' | 'useBadge'> {
  itemProps: ItemBadgeProps;
}

const ItemBadge = ({ pluginId, useBadge, itemProps }: ItemBadgeComponentProps) => {
  const description = useBadge(itemProps);

  if (description === null) {
    return null;
  }

  const { data: badge } = descriptionSchema.safeParse(description);

  if (!badge) {
    if (!warnedPluginIds.has(pluginId)) {
      warnedPluginIds.add(pluginId);
      console.warn(
        `[unstable_addItemBadge]: skipped an invalid badge of the plugin "${pluginId}". It needs a \`label\`, and either a \`text\` of 1 or 2 characters with a CSS \`color\`, or an \`icon\` element. Return \`null\` for no badge.`
      );
    }

    return null;
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={<Avatar role="img" aria-label={badge.label} className="ms-1 size-5.5" />}
      >
        {badge.text !== undefined ? (
          <AvatarFallback
            // TODO: check with design whether the initials stay at 10px or move to the standard text-2xs (11px)
            className="overflow-hidden text-[10px] font-bold text-white"
            style={{ backgroundColor: badge.color }}
          >
            {badge.text}
          </AvatarFallback>
        ) : (
          <AvatarFallback className="[&_svg]:size-3.5">{badge.icon}</AvatarFallback>
        )}
      </TooltipTrigger>
      {/* TODO: remove pointer-events-auto when the picker moves to the /next Dialog. Accepted workaround:
          the v2 Radix picker modal turns off pointer events on the /next Tooltip, which closes it on hover */}
      <TooltipContent className="pointer-events-auto" data-item-badge-tooltip="">
        {badge.label}
      </TooltipContent>
    </Tooltip>
  );
};

/** The registered badges of one file or folder. Each brings its own margin, so render them in a row with no gap */
export const ItemBadges = (props: ItemBadgeProps) =>
  badges.map(({ key, pluginId, useBadge }) => (
    <ItemBadge key={key} pluginId={pluginId} useBadge={useBadge} itemProps={props} />
  ));
