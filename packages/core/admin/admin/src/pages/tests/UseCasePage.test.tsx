import { fireEvent } from '@testing-library/react';
import { render, screen, server, waitFor } from '@tests/utils';
import { delay, http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';

import { UseCasePage } from '../UseCasePage';

const REGISTER_URL = 'https://analytics.strapi.io/register';
const SUCCESS_MESSAGE = 'Project has been successfully created';

const LocationDisplay = () => {
  const { pathname, search } = useLocation();

  return <p data-testid="location">{`${pathname}${search}`}</p>;
};

const renderPage = () =>
  render(
    <>
      <UseCasePage />
      <LocationDisplay />
    </>,
    { initialEntries: ['/usecase?hasAdmin=true'] }
  );

describe('Admin | UseCasePage', () => {
  describe('finishing the onboarding', () => {
    const expectOnboardingDone = async () => {
      expect(await screen.findByText(SUCCESS_MESSAGE)).toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/));
    };

    it('sends the role to the analytics hub and goes to the dashboard', async () => {
      const requests: unknown[] = [];
      server.use(
        http.post(REGISTER_URL, async ({ request }) => {
          requests.push(await request.json());

          return new HttpResponse();
        })
      );

      const { user } = renderPage();

      await user.click(screen.getByRole('combobox', { name: 'What type of work do you do?' }));
      await user.click(screen.getByRole('option', { name: 'Front-end developer' }));
      fireEvent.click(screen.getByRole('button', { name: 'Finish' }));

      await expectOnboardingDone();
      await waitFor(() => expect(requests).toHaveLength(1));
      expect(requests[0]).toMatchObject({ persona: { role: 'front_end_developer' } });
    });

    it('skips the role but still goes to the dashboard', async () => {
      const requests: unknown[] = [];
      server.use(
        http.post(REGISTER_URL, async ({ request }) => {
          requests.push(await request.json());

          return new HttpResponse();
        })
      );

      const { user } = renderPage();

      await user.click(screen.getByRole('button', { name: 'Skip this question' }));

      await expectOnboardingDone();
      await waitFor(() => expect(requests).toHaveLength(1));
      expect(requests[0]).toMatchObject({ persona: {} });
      expect(requests[0]).not.toHaveProperty('persona.role');
    });

    // An ad blocker or a firewall makes the request fail at the network level
    it('goes to the dashboard when the analytics request is blocked', async () => {
      server.use(http.post(REGISTER_URL, () => HttpResponse.error()));

      const { user } = renderPage();

      await user.click(screen.getByRole('combobox', { name: 'What type of work do you do?' }));
      await user.click(screen.getByRole('option', { name: 'Front-end developer' }));
      fireEvent.click(screen.getByRole('button', { name: 'Finish' }));

      await expectOnboardingDone();
    });

    it('goes to the dashboard when skipping and the analytics request is blocked', async () => {
      server.use(http.post(REGISTER_URL, () => HttpResponse.error()));

      const { user } = renderPage();

      await user.click(screen.getByRole('button', { name: 'Skip this question' }));

      await expectOnboardingDone();
    });

    it('goes to the dashboard when the analytics request never answers', async () => {
      server.use(
        http.post(REGISTER_URL, async () => {
          await delay('infinite');

          return new HttpResponse();
        })
      );

      const { user } = renderPage();

      await user.click(screen.getByRole('button', { name: 'Skip this question' }));

      await expectOnboardingDone();
    });
  });

  it('should not show Other input if select value is not Other', async () => {
    const { queryByTestId, user } = render(<UseCasePage />);

    const selectInput = screen.getByRole('combobox', { name: 'What type of work do you do?' });

    await user.click(selectInput);

    await user.click(screen.getByRole('option', { name: 'Front-end developer' }));

    expect(queryByTestId('other')).not.toBeInTheDocument();
  });

  it('should show Other input if select value is Other', async () => {
    const { user } = render(<UseCasePage />);

    const selectInput = screen.getByRole('combobox', { name: 'What type of work do you do?' });

    await user.click(selectInput);

    await user.click(screen.getByRole('option', { name: 'Other' }));

    expect(await screen.findByRole('textbox', { name: 'Other' })).toBeInTheDocument();
  });
});
