import * as React from 'react';

import { useStrapiApp } from '@strapi/admin/strapi-admin';
import { Box, SingleSelectOption, Typography } from '@strapi/design-system';
import { useIntl, type MessageDescriptor } from 'react-intl';

import { HOOKS } from '../constants';

import type { Release } from '../../../shared/contracts/releases';

// A release as the "Add to release" select gets it: plugins may have added their own fields
type SelectRelease = Pick<Release, 'id' | 'name'>;

interface ReleaseSelectGroup<TRelease extends SelectRelease = SelectRelease> {
  /** Shown above the group's releases. A group without a label shows its releases only */
  label?: MessageDescriptor | string;
  releases: TRelease[];
}

interface GroupReleasesInSelectArgs<TRelease extends SelectRelease = SelectRelease> {
  /** The releases the select offers, as the server sent them */
  releases: TRelease[];
  /** One group with every release, until a plugin changes it */
  groups: ReleaseSelectGroup<TRelease>[];
  /** A line under the select */
  help?: MessageDescriptor | string;
}

const isGroup = (group: unknown): group is ReleaseSelectGroup =>
  typeof group === 'object' &&
  group !== null &&
  Array.isArray((group as ReleaseSelectGroup).releases);

/**
 * The releases of the "Add to release" select, in the groups plugins make, with their help line
 */
const useReleaseSelectGroups = <TRelease extends SelectRelease>(
  releases: TRelease[] | undefined
) => {
  const runHookWaterfall = useStrapiApp('ReleaseSelect', (state) => state.runHookWaterfall);
  const { formatMessage } = useIntl();

  // Once per list of releases: the handlers run, and warn, only when the releases change
  return React.useMemo(() => {
    const all = releases ?? [];
    const result = runHookWaterfall(HOOKS.GROUP_RELEASES_IN_SELECT, {
      releases: all,
      groups: [{ releases: all }],
    }) as GroupReleasesInSelectArgs<TRelease> | undefined;

    const format = (text: MessageDescriptor | string | undefined) =>
      typeof text === 'object' && text !== null ? formatMessage(text) : text;

    // A plugin that returns something else breaks the select: keep core's list instead
    if (!Array.isArray(result?.groups) || !result.groups.every(isGroup)) {
      console.warn(
        `${HOOKS.GROUP_RELEASES_IN_SELECT}: groups must be an array of { label?, releases }`
      );

      return { groups: [{ label: undefined, releases: all }], help: undefined, count: all.length };
    }

    return {
      groups: result.groups.map((group) => ({ ...group, label: format(group.label) })),
      help: format(result.help),
      // What the select offers: a plugin may leave releases out
      count: result.groups.reduce((total, group) => total + group.releases.length, 0),
    };
  }, [releases, runHookWaterfall, formatMessage]);
};

interface ReleaseSelectOptionsProps {
  groups: Array<{ label?: string; releases: SelectRelease[] }>;
}

/** The options of the select, each group under its label */
const ReleaseSelectOptions = ({ groups }: ReleaseSelectOptionsProps) => (
  <>
    {groups.map((group, index) => (
      // A release is in one group at most: its first release tells groups with the same label apart
      <React.Fragment key={`${group.label ?? ''}:${group.releases[0]?.id ?? 'empty'}`}>
        {group.label && group.releases.length > 0 && (
          <Box paddingTop={index > 0 ? 3 : 2} paddingBottom={1} paddingLeft={4} paddingRight={4}>
            <Typography variant="sigma" textColor="neutral600">
              {group.label}
            </Typography>
          </Box>
        )}
        {group.releases.map((release) => (
          <SingleSelectOption key={release.id} value={release.id}>
            {release.name}
          </SingleSelectOption>
        ))}
      </React.Fragment>
    ))}
  </>
);

export { ReleaseSelectOptions, useReleaseSelectGroups };
export type { GroupReleasesInSelectArgs, ReleaseSelectGroup, SelectRelease };
