import { fireEvent, render, server, screen } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { EditPage } from '../EditPage';

const webhook = {
  id: 1,
  name: 'deploy',
  url: 'http://hook.internal',
  headers: {},
  events: ['entry.create'],
  isEnabled: true,
};

// The error the server sends when a `server.webhooks.destinationChecks` option blocks the URL
const blockedDestination = (option: string) =>
  HttpResponse.json(
    {
      data: null,
      error: {
        status: 400,
        name: 'ApplicationError',
        message: `hook.internal resolves to 10.0.0.5, which server.webhooks.destinationChecks.${option} blocks. Set it to false to allow it.`,
        details: { option, hostname: 'hook.internal', address: '10.0.0.5' },
      },
    },
    { status: 400 }
  );

describe('Webhooks | EditPage', () => {
  beforeEach(() => {
    server.use(
      http.get('/admin/webhooks/:id', () => HttpResponse.json({ data: webhook })),
      // No content types, so the events table only lists the entry events
      http.get('/content-manager/content-types', () => HttpResponse.json({ data: [] }))
    );
  });

  it('explains why a blocked webhook was not triggered, without technical details', async () => {
    server.use(
      http.post('/admin/webhooks/:id/trigger', () => blockedDestination('blockPrivateNetworks'))
    );

    const { user } = render(<EditPage />, { initialEntries: ['/settings/webhooks/1'] });

    await user.click(await screen.findByRole('button', { name: 'Trigger' }));

    expect(
      await screen.findByText(
        "This URL points to a private network, so webhooks can't be sent to it. A developer can allow it in the server configuration."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/destinationChecks/)).not.toBeInTheDocument();
    // The trigger result panel isn't left waiting for a result that won't come
    expect(screen.queryByText(/pending/i)).not.toBeInTheDocument();
  });

  it.each([
    ['created', '/settings/webhooks/create'],
    ['updated', '/settings/webhooks/1'],
  ])('explains on the url field why a blocked URL was not %s', async (_, path) => {
    server.use(
      http.post('/admin/webhooks', () => blockedDestination('blockLoopback')),
      http.put('/admin/webhooks/:id', () => blockedDestination('blockLoopback'))
    );

    const { user } = render(<EditPage />, { initialEntries: [path] });

    const name = await screen.findByRole('textbox', { name: /name/i });
    await user.clear(name);
    await user.type(name, 'deploy');
    const url = screen.getByRole('textbox', { name: /url/i });
    await user.clear(url);
    await user.type(url, 'http://localhost:4000/hook');
    // As in the WebhookForm tests, `user.click` doesn't submit this form here and `fireEvent` does
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const message =
      "This URL points to this server, so webhooks can't be sent to it. A developer can allow it in the server configuration.";

    // Once: on the field, and not in a notification too
    expect(await screen.findAllByText(message)).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: /url/i })).toHaveAccessibleDescription(message);
    expect(screen.queryByText(/destinationChecks/)).not.toBeInTheDocument();
  });

  it('shows a validation error that has no field details', async () => {
    server.use(
      http.put('/admin/webhooks/:id', () =>
        HttpResponse.json(
          {
            data: null,
            error: { status: 400, name: 'ValidationError', message: 'Rejected by a lifecycle' },
          },
          { status: 400 }
        )
      )
    );

    const { user } = render(<EditPage />, { initialEntries: ['/settings/webhooks/1'] });

    const url = await screen.findByRole('textbox', { name: /url/i });
    await user.type(url, '/hook');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Rejected by a lifecycle')).toBeInTheDocument();
  });
});
