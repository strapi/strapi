import { render, screen } from '@tests/utils';

import admin from '../../index';
import { INJECTION_ZONES, InjectionZone } from '../InjectionZone';

import type { StrapiApp } from '@strapi/admin/strapi-admin';

type Zones = typeof INJECTION_ZONES;

/**
 * The plugins the admin knows, by id. `Plugin` in `@strapi/admin` is exported as a type only, so
 * this stand-in copies its two zone methods.
 */
const mockPlugins: Record<string, unknown> = {};

type ZoneComponent = Zones['listView']['informations'][number];

const createPlugin = (injectionZones: Zones) => {
  // As in `Plugin`, zones are looked up by name
  const zones: Record<string, Record<string, ZoneComponent[]>> = injectionZones;

  return {
    getInjectedComponents: (container: string, block: string) => zones[container][block],
    injectComponent: (container: string, block: string, component: ZoneComponent) => {
      zones[container][block].push(component);
    },
  };
};

jest.mock('@strapi/admin/strapi-admin', () => ({
  ...jest.requireActual('@strapi/admin/strapi-admin'),
  useStrapiApp: jest.fn((_name, getter) =>
    getter({ getPlugin: (pluginId: string) => mockPlugins[pluginId] })
  ),
}));

const registerReviewWorkflows = (isEnabled: boolean) => {
  const registerPlugin = jest.fn(
    ({ id, injectionZones }: { id: string; injectionZones: Zones }) => {
      mockPlugins[id] = createPlugin(injectionZones);
    }
  );
  const app = {
    registerPlugin,
    registerHook: jest.fn(),
    addSettingsLink: jest.fn(),
    getPlugin: () => ({ apis: {} }),
    widgets: { register: jest.fn() },
  } as unknown as StrapiApp;

  const { isEnabled: originalIsEnabled } = window.strapi.features;
  window.strapi.features.isEnabled = () => isEnabled;

  try {
    (admin.register as (app: StrapiApp) => void)(app);
  } finally {
    window.strapi.features.isEnabled = originalIsEnabled;
  }

  return registerPlugin;
};

const reviewWorkflows = () =>
  mockPlugins['review-workflows'] as ReturnType<typeof createPlugin> | undefined;

describe('Review Workflows injection zones', () => {
  beforeEach(() => {
    delete mockPlugins['review-workflows'];
    INJECTION_ZONES.listView.informations.length = 0;
    INJECTION_ZONES.editView.informations.length = 0;
    INJECTION_ZONES.entry.stageOption.length = 0;
  });

  it('registers the plugin with its zones only when the feature is on', () => {
    expect(registerReviewWorkflows(false)).not.toHaveBeenCalled();

    const registerPlugin = registerReviewWorkflows(true);

    expect(registerPlugin).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'review-workflows', injectionZones: INJECTION_ZONES })
    );
  });

  it('renders the components plugins add, in order, with the props of the area', () => {
    registerReviewWorkflows(true);
    reviewWorkflows()!.injectComponent('listView', 'informations', {
      name: 'first',
      Component: ({ workflows }: { workflows?: Array<{ name: string }> }) => (
        <p>{`first: ${workflows?.map(({ name }) => name).join(', ')}`}</p>
      ),
    });
    reviewWorkflows()!.injectComponent('listView', 'informations', {
      name: 'second',
      Component: () => <p>second</p>,
    });

    render(<InjectionZone area="listView.informations" workflows={[{ name: 'Editorial' }]} />);

    const notes = screen.getAllByRole('paragraph');
    expect(notes.map((note) => note.textContent)).toEqual(['first: Editorial', 'second']);
    // The list page has no gap between its blocks, so the zone keeps its own
    expect(notes[0].parentElement).toHaveClass('mb-6');
  });

  it('renders only the components of its own area', () => {
    registerReviewWorkflows(true);
    reviewWorkflows()!.injectComponent('editView', 'informations', {
      name: 'edit',
      Component: () => <p>edit</p>,
    });

    render(<InjectionZone area="listView.informations" />);

    expect(screen.queryByText('edit')).not.toBeInTheDocument();
  });

  it('renders no wrapper when no plugin added a component', () => {
    registerReviewWorkflows(true);

    render(
      <div data-testid="zone">
        <InjectionZone area="editView.informations" />
      </div>
    );

    expect(screen.getByTestId('zone')).toBeEmptyDOMElement();
  });

  it.each(['listView.informations', 'editView.informations'] as const)(
    'hides the %s wrapper when every component returns null',
    (area) => {
      registerReviewWorkflows(true);
      const [container] = area.split('.') as ['listView' | 'editView'];
      reviewWorkflows()!.injectComponent(container, 'informations', {
        name: 'nothing-to-say',
        Component: () => null,
      });

      render(
        <div data-testid="zone">
          <InjectionZone area={area} />
        </div>
      );

      // The wrapper stays, with no content: `empty:hidden` takes it out of the layout
      const wrapper = screen.getByTestId('zone').firstElementChild;
      expect(wrapper).toBeEmptyDOMElement();
      expect(wrapper).toHaveClass('empty:hidden');
    }
  );

  it('renders the stage option zone inline, with the stage', () => {
    registerReviewWorkflows(true);
    reviewWorkflows()!.injectComponent('entry', 'stageOption', {
      name: 'reason',
      Component: ({ stage }: { stage?: { name: string } }) => (
        <em>{`No role for ${stage?.name}`}</em>
      ),
    });

    render(<InjectionZone area="entry.stageOption" stage={{ name: 'Reviewed' }} />);

    const reason = screen.getByText('No role for Reviewed');
    // A stage option is a line of text: no block element
    expect(reason.parentElement?.tagName).toBe('SPAN');
  });

  it('renders nothing when the plugin is not registered', () => {
    render(
      <div data-testid="zone">
        <InjectionZone area="editView.informations" />
      </div>
    );

    expect(screen.getByTestId('zone')).toBeEmptyDOMElement();
  });
});
