import { waitForElementToBeRemoved } from '@testing-library/react';
import { render as renderRTL, waitFor, server, screen } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';

import { StageSelect } from '../StageSelect';

const defaultDocument = {
  document: {
    documentId: '12345',
    id: 12345,
    ['strapi_stage']: {
      id: 1,
      color: '#4945FF',
      name: 'Stage 1',
    },
  },
};

const useDocumentMock = jest.fn().mockReturnValue(defaultDocument);

jest.mock('@strapi/content-manager/strapi-admin', () => ({
  get unstable_useDocument() {
    return useDocumentMock;
  },
}));

const respondWithStages = (data: Array<{ id: number; name: string; canTransitionTo: boolean }>) =>
  server.use(
    http.get(
      '/review-workflows/content-manager/:collectionType/:contentType/:id/stages',
      () =>
        HttpResponse.json({
          data: data.map((stage) => ({ color: '#4945FF', ...stage })),
          meta: { workflowCount: 1, stageCount: data.length + 1, canTransition: true },
        }),
      { once: true }
    )
  );

afterEach(() => {
  useDocumentMock.mockReturnValue(defaultDocument);
});

describe('StageSelect', () => {
  const render = ({ isCompact }: { isCompact?: boolean } = {}) =>
    renderRTL(<StageSelect isCompact={isCompact} />, {
      renderOptions: {
        wrapper: ({ children }) => {
          return (
            <Routes>
              <Route path="/content-manager/:collectionType/:slug/:id" element={children} />
            </Routes>
          );
        },
      },
      initialEntries: ['/content-manager/collection-types/api::address.address/1234'],
    });

  it('renders a select input, if a workflow stage is assigned to the entity', async () => {
    const { user } = render();

    await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));

    await screen.findByRole('combobox');

    expect(screen.getByRole('combobox')).toHaveTextContent('Stage 1');

    await user.click(screen.getByRole('combobox'));

    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.queryByText(/You do not have/)).not.toBeInTheDocument();
  });

  it('shows the stages the user cannot move to as disabled, with a hint', async () => {
    respondWithStages([
      { id: 2, name: 'Stage 2', canTransitionTo: true },
      { id: 3, name: 'Stage 3', canTransitionTo: false },
    ]);

    const { user } = render();

    await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));
    await screen.findByText('You do not have a role that can move entries to Stage 3.');

    await user.click(screen.getByRole('combobox'));

    expect(screen.getByRole('option', { name: 'Stage 2' })).not.toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(screen.getByRole('option', { name: 'Stage 3' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
  });

  it('shows the locked stages hint to screen readers only in the side panel', async () => {
    respondWithStages([
      { id: 2, name: 'Stage 2', canTransitionTo: true },
      { id: 3, name: 'Stage 3', canTransitionTo: false },
    ]);

    render();

    await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));
    const hint = await screen.findByText(
      'You do not have a role that can move entries to Stage 3.'
    );

    // The VisuallyHidden wrapper has no role or text of its own
    // eslint-disable-next-line testing-library/no-node-access
    expect(hint.parentElement).toHaveStyle({ position: 'absolute', width: '1px', height: '1px' });
    expect(screen.getByRole('combobox')).toHaveAccessibleDescription(
      'You do not have a role that can move entries to Stage 3.'
    );
  });

  it('describes the select with the hint in the compact select', async () => {
    respondWithStages([
      { id: 2, name: 'Stage 2', canTransitionTo: true },
      { id: 3, name: 'Stage 3', canTransitionTo: false },
    ]);

    render({ isCompact: true });

    await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));

    await waitFor(() =>
      expect(screen.getByRole('combobox')).toHaveAccessibleDescription(
        'You do not have a role that can move entries to Stage 3.'
      )
    );
  });

  it('shows no tooltip over the open list in the compact select', async () => {
    respondWithStages([
      { id: 2, name: 'Stage 2', canTransitionTo: true },
      { id: 3, name: 'Stage 3', canTransitionTo: false },
    ]);

    const { user } = render({ isCompact: true });

    await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));
    await waitFor(() =>
      expect(screen.getByRole('combobox')).toHaveAccessibleDescription(
        'You do not have a role that can move entries to Stage 3.'
      )
    );

    await user.hover(screen.getByRole('combobox'));
    screen.getByRole('combobox').focus();

    // Wait past the 500ms tooltip delay
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('shows the hint as a tooltip on the disabled compact select', async () => {
    respondWithStages([]);

    const { user } = render({ isCompact: true });

    await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));

    await user.hover(screen.getByRole('combobox'));

    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'This workflow has only one stage. Add stages to move entries between them.'
    );
  });

  it('renders the select as disabled with a visible hint, if the user cannot move to any listed stage', async () => {
    respondWithStages([
      { id: 2, name: 'Stage 2', canTransitionTo: false },
      { id: 3, name: 'Stage 3', canTransitionTo: false },
    ]);

    render();

    await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));
    const hint = await screen.findByText('You do not have permission to change the review stage.');

    expect(screen.getByRole('combobox')).toHaveAttribute('aria-disabled', 'true');
    // The VisuallyHidden wrapper has no role or text of its own
    // eslint-disable-next-line testing-library/no-node-access
    expect(hint.parentElement).not.toHaveStyle({ position: 'absolute' });
  });

  it("renders the select as disabled with a hint, if there aren't any stages", async () => {
    server.use(
      http.get(
        '/review-workflows/content-manager/:collectionType/:contentType/:id/stages',
        () => HttpResponse.json({ data: [] }),
        { once: true }
      )
    );

    render();

    await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));

    await waitFor(() =>
      expect(screen.queryByRole('combobox')).toHaveAttribute('aria-disabled', 'true')
    );
    const hint = await screen.findByText('You do not have permission to change the review stage.');
    // The VisuallyHidden wrapper has no role or text of its own
    // eslint-disable-next-line testing-library/no-node-access
    expect(hint.parentElement).not.toHaveStyle({ position: 'absolute' });
  });

  it('shows the single-stage hint when the workflow has one stage (empty options but meta says so)', async () => {
    server.use(
      http.get(
        '/review-workflows/content-manager/:collectionType/:contentType/:id/stages',
        () =>
          HttpResponse.json({
            data: [],
            meta: {
              workflowCount: 1,
              stageCount: 1,
              canTransition: true,
            },
          }),
        { once: true }
      )
    );

    render();

    await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));

    await waitFor(() =>
      expect(screen.queryByRole('combobox')).toHaveAttribute('aria-disabled', 'true')
    );
    // Matches `defaultMessage` in `StageSelect.tsx`; full `en.json` copy may differ in the app.
    await screen.findByText(
      'This workflow has only one stage. Add stages to move entries between them.'
    );
  });

  it('shows the no-permission hint when there are multiple stages but the user cannot transition', async () => {
    server.use(
      http.get(
        '/review-workflows/content-manager/:collectionType/:contentType/:id/stages',
        () =>
          HttpResponse.json({
            data: [],
            meta: {
              workflowCount: 1,
              stageCount: 3,
              canTransition: false,
            },
          }),
        { once: true }
      )
    );

    render();

    await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));

    await waitFor(() =>
      expect(screen.queryByRole('combobox')).toHaveAttribute('aria-disabled', 'true')
    );
    await screen.findByText('You do not have permission to change the review stage.');
  });

  it('renders the select as disabled with a "save first" hint when the locale entry does not exist yet', async () => {
    useDocumentMock.mockReturnValue({ document: undefined });

    server.use(
      http.get(
        '/review-workflows/content-manager/:collectionType/:contentType/:id/stages',
        () =>
          HttpResponse.json({
            data: [],
            meta: { workflowCount: 1, stageCount: 2, canTransition: true },
          }),
        { once: true }
      )
    );

    render();

    await waitFor(() =>
      expect(screen.queryByRole('combobox')).toHaveAttribute('aria-disabled', 'true')
    );
    await screen.findByText('Save this entry to set a review stage.');
    expect(
      screen.queryByText('You do not have permission to change the review stage.')
    ).not.toBeInTheDocument();
  });

  describe('license limits', () => {
    const serveLicenseLimits = (options: Record<string, string>) =>
      server.use(
        http.get('/admin/license-limit-information', () =>
          HttpResponse.json({
            data: { features: [{ name: 'review-workflows', options }] },
          })
        )
      );

    it('updates the stage when the instance is above the workflow limit', async () => {
      // The stages handler reports 10 workflows
      serveLicenseLimits({ numberOfWorkflows: '2', stagesPerWorkflow: '200' });
      const updateStage = jest.fn();
      server.use(
        http.put(
          '/review-workflows/content-manager/:collectionType/:contentType/:id/stage',
          async ({ request }) => {
            updateStage(await request.json());
            return HttpResponse.json({ data: { id: 12345 } });
          }
        )
      );

      const { user } = render();

      await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));
      await user.click(await screen.findByRole('combobox'));
      await user.click(screen.getByRole('option', { name: 'Stage 2' }));

      await waitFor(() => expect(updateStage).toHaveBeenCalledWith({ data: { id: 2 } }));
      expect(
        screen.queryByText('You’ve reached the limit of workflows in your plan')
      ).not.toBeInTheDocument();
    });

    it('shows the limits modal instead of updating when the workflow is above the stage limit', async () => {
      serveLicenseLimits({ numberOfWorkflows: '200', stagesPerWorkflow: '1' });
      const updateStage = jest.fn();
      server.use(
        http.put('/review-workflows/content-manager/:collectionType/:contentType/:id/stage', () => {
          updateStage();
          return HttpResponse.json({ data: { id: 12345 } });
        })
      );

      const { user } = render();

      await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));
      await user.click(await screen.findByRole('combobox'));
      await user.click(screen.getByRole('option', { name: 'Stage 2' }));

      await screen.findByText(
        'You have reached the limit of stages for this workflow in your plan'
      );
      expect(updateStage).not.toHaveBeenCalled();
    });

    it('counts only the stages the user can move to against the stage limit', async () => {
      serveLicenseLimits({ numberOfWorkflows: '200', stagesPerWorkflow: '1' });
      respondWithStages([
        { id: 2, name: 'Stage 2', canTransitionTo: true },
        { id: 3, name: 'Stage 3', canTransitionTo: false },
      ]);
      const updateStage = jest.fn();
      server.use(
        http.put('/review-workflows/content-manager/:collectionType/:contentType/:id/stage', () => {
          updateStage();
          return HttpResponse.json({ data: { id: 12345 } });
        })
      );

      const { user } = render();

      await waitForElementToBeRemoved(() => screen.queryByTestId('loader'));
      await user.click(await screen.findByRole('combobox'));
      await user.click(screen.getByRole('option', { name: 'Stage 2' }));

      await waitFor(() => expect(updateStage).toHaveBeenCalled());
      expect(
        screen.queryByText('You have reached the limit of stages for this workflow in your plan')
      ).not.toBeInTheDocument();
    });
  });
});
