import { fireEvent } from '@testing-library/react';
import { render, screen, server } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';

import { INJECTION_ZONES } from '../../../components/InjectionZone';
import { EditPage } from '../id';
import { ReviewWorkflowsListView } from '../index';

/**
 * The Review Workflows plugin as the admin registers it, reading the zones as `Plugin` in
 * `@strapi/admin` does.
 */
const mockReviewWorkflowsPlugin = {
  getInjectedComponents: (container: 'listView' | 'editView', block: 'informations') =>
    INJECTION_ZONES[container][block],
};

jest.mock('@strapi/admin/strapi-admin', () => ({
  ...jest.requireActual('@strapi/admin/strapi-admin'),
  useRBAC: jest.fn(() => ({
    isLoading: false,
    allowedActions: { canCreate: true, canDelete: true, canRead: true, canUpdate: true },
  })),
  useStrapiApp: jest.fn((_name, getter) =>
    getter({
      getPlugin: (pluginId: string) =>
        pluginId === 'review-workflows' ? mockReviewWorkflowsPlugin : undefined,
    })
  ),
}));

jest.mock('@strapi/admin/strapi-admin/ee', () => {
  const reviewWorkflowsLimits = { numberOfWorkflows: '10', stagesPerWorkflow: '10' };

  return {
    ...jest.requireActual('@strapi/admin/strapi-admin/ee'),
    useLicenseLimits: jest.fn(() => ({
      isLoading: false,
      getFeature: () => reviewWorkflowsLimits,
    })),
  };
});

interface TestWorkflow {
  name: string;
  stages: unknown[];
}

const createWorkflow = (id: number) => ({
  id,
  name: `Workflow ${id}`,
  contentTypes: [],
  stageRequiredToPublish: null,
  stages: [{ id, name: 'To Review', color: '#4945FF', permissions: [] }],
});

const renderAt = (path: string) =>
  render(
    <Routes>
      <Route path="/settings/review-workflows" element={<ReviewWorkflowsListView />} />
      <Route path="/settings/review-workflows/:id" element={<EditPage />} />
    </Routes>,
    { initialEntries: [path] }
  );

describe('Review Workflows settings | plugin information', () => {
  beforeEach(() => {
    INJECTION_ZONES.listView.informations.length = 0;
    INJECTION_ZONES.editView.informations.length = 0;

    const workflows = [createWorkflow(1), createWorkflow(2)];

    server.use(
      http.get('/review-workflows/workflows', () =>
        HttpResponse.json({ data: workflows, meta: { workflowCount: workflows.length } })
      ),
      http.get('/admin/roles', () => HttpResponse.json({ data: [] }))
    );
  });

  it('shows the plugin information above the workflow list, with the workflows', async () => {
    INJECTION_ZONES.listView.informations.push({
      name: 'demo',
      Component: ({ workflows }: { workflows?: TestWorkflow[] }) => (
        <p>{`Shared: ${workflows?.map(({ name }) => name).join(', ')}`}</p>
      ),
    });

    renderAt('/settings/review-workflows');

    expect(await screen.findByText('Shared: Workflow 1, Workflow 2')).toBeInTheDocument();
  });

  it('shows the plugin information above the stages, with the workflow as edited', async () => {
    INJECTION_ZONES.editView.informations.push({
      name: 'demo',
      Component: ({ values }: { values?: TestWorkflow }) => (
        <p>{`Edited: ${values?.name}, ${values?.stages.length} stage(s)`}</p>
      ),
    });

    renderAt('/settings/review-workflows/1');

    expect(await screen.findByText('Edited: Workflow 1, 1 stage(s)')).toBeInTheDocument();

    // Follows changes that are not saved yet
    fireEvent.change(screen.getByRole('textbox', { name: /workflow name/i }), {
      target: { value: 'Renamed' },
    });

    expect(await screen.findByText('Edited: Renamed, 1 stage(s)')).toBeInTheDocument();
  });

  it('shows the plugin information on the create page', async () => {
    INJECTION_ZONES.editView.informations.push({
      name: 'demo',
      Component: ({ values }: { values?: TestWorkflow }) => (
        <p>{`New: "${values?.name}", ${values?.stages.length} stage(s)`}</p>
      ),
    });

    renderAt('/settings/review-workflows/create');

    expect(await screen.findByText('New: "", 0 stage(s)')).toBeInTheDocument();
  });
});
