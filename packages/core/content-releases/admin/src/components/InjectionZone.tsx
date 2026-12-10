import { useStrapiApp } from '@strapi/admin/strapi-admin';

import { PLUGIN_ID } from '../constants';

import type { Plugin } from '@strapi/admin/strapi-admin';

// The shape `Plugin` stores for each component a plugin adds. The admin's `InjectionZoneComponent`
// type also requires the `slug` the Content Manager passes, which these zones don't.
type InjectionZoneComponent = Plugin['injectionZones'][string][string][number];

type InjectionZones = {
  releaseDetailsView: { informations: InjectionZoneComponent[]; status: InjectionZoneComponent[] };
};

/**
 * Places in Releases where other plugins can add their own components with
 * `app.getPlugin('content-releases').injectComponent(container, block, { name, Component })`, as
 * in the Content Manager.
 */
const INJECTION_ZONES: InjectionZones = {
  releaseDetailsView: { informations: [], status: [] },
};

type InjectionZoneArea = 'releaseDetailsView.informations' | 'releaseDetailsView.status';

const AREA_CLASS_NAMES: Record<InjectionZoneArea, string> = {
  'releaseDetailsView.informations': 'flex flex-col gap-4',
  'releaseDetailsView.status': 'flex items-center gap-2',
};

/**
 * Renders the components plugins added to an area, each with the props given here. Renders nothing
 * when no plugin added one, so the page keeps its layout.
 */
const InjectionZone = ({ area, ...props }: { area: InjectionZoneArea; [key: string]: unknown }) => {
  const getPlugin = useStrapiApp('ContentReleasesInjectionZone', (state) => state.getPlugin);
  const [container, block] = area.split('.') as ['releaseDetailsView', 'informations' | 'status'];
  const components = getPlugin(PLUGIN_ID)?.getInjectedComponents(container, block) ?? [];

  if (components.length === 0) {
    return null;
  }

  return (
    <div className={AREA_CLASS_NAMES[area]}>
      {components.map(({ name, Component }) => (
        <Component key={name} {...props} />
      ))}
    </div>
  );
};

export { InjectionZone, INJECTION_ZONES };
export type { InjectionZoneArea, InjectionZones };
