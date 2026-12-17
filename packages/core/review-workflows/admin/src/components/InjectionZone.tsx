import { useStrapiApp } from '@strapi/admin/strapi-admin';

import { PLUGIN_ID } from '../constants';

import type { Plugin } from '@strapi/admin/strapi-admin';

// The shape `Plugin` stores for each component a plugin adds. The admin's `InjectionZoneComponent`
// type also requires the `slug` the Content Manager passes, which these zones don't.
type InjectionZoneComponent = Plugin['injectionZones'][string][string][number];

type InjectionZones = {
  listView: { informations: InjectionZoneComponent[] };
  editView: { informations: InjectionZoneComponent[] };
  entry: { stageOption: InjectionZoneComponent[] };
};

/**
 * Places in the Review Workflows settings where other plugins can add their own components with
 * `app.getPlugin('review-workflows')?.injectComponent(container, block, { name, Component })`, as
 * in the Content Manager. The plugin is only registered when the Review Workflows feature is on.
 */
const INJECTION_ZONES: InjectionZones = {
  listView: { informations: [] },
  editView: { informations: [] },
  entry: { stageOption: [] },
};

type InjectionZoneArea = 'listView.informations' | 'editView.informations' | 'entry.stageOption';

// The list page has no gap between its blocks, the edit page has one. `empty:hidden` keeps the
// page as it was when every component returns null (a hidden element takes no flex gap).
const AREA_CLASS_NAMES: Record<InjectionZoneArea, string> = {
  'listView.informations': 'flex flex-col gap-4 mb-6 empty:hidden',
  'editView.informations': 'flex flex-col gap-4 empty:hidden',
  'entry.stageOption': 'flex gap-2 empty:hidden',
};

// A stage option is a line of text, where a `div` is not allowed
const AREA_TAGS: Partial<Record<InjectionZoneArea, 'span'>> = {
  'entry.stageOption': 'span',
};

const InjectionZone = ({ area, ...props }: { area: InjectionZoneArea; [key: string]: unknown }) => {
  const getPlugin = useStrapiApp('ReviewWorkflowsInjectionZone', (state) => state.getPlugin);
  const [container, block] = area.split('.') as [keyof InjectionZones, string];
  const components = getPlugin(PLUGIN_ID)?.getInjectedComponents(container, block) ?? [];

  if (components.length === 0) {
    return null;
  }

  const Wrapper = AREA_TAGS[area] ?? 'div';

  return (
    <Wrapper className={AREA_CLASS_NAMES[area]}>
      {components.map(({ name, Component }) => (
        <Component key={name} {...props} />
      ))}
    </Wrapper>
  );
};

export { InjectionZone, INJECTION_ZONES };
export type { InjectionZoneArea, InjectionZones };
