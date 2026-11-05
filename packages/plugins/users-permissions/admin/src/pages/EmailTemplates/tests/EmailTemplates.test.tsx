import * as React from 'react';

import { http, HttpResponse } from 'msw';
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

import { server } from '../../../../tests/server';
import { render, screen, waitFor } from '../../../../tests/utils';
import { EmailTemplatesPage } from '../EmailTemplates';

vi.mock('@strapi/strapi/admin', async (importOriginal) => ({
  ...(await importOriginal()),
  useRBAC: vi.fn().mockImplementation(() => ({
    isLoading: false,
    allowedActions: { canUpdate: true },
  })),
}));

describe('ADMIN | Pages | Settings | Email Templates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(() => {
    vi.clearAllMocks();
  });

  it('renders and matches the snapshot', async () => {
    render(<EmailTemplatesPage />);

    await waitFor(() => {
      expect(screen.getByText('Reset password')).toBeInTheDocument();
    });
  });
});

it('saves an edited template while retaining the other email template', async () => {
  const save = vi.fn();
  server.use(
    http.put('*/users-permissions/email-templates', async ({ request }) => {
      save(await request.json());

      return HttpResponse.json({ ok: true });
    })
  );
  const { findByText, getByRole, findByRole, user } = render(<EmailTemplatesPage />);
  await user.click(await findByText('Reset password'));
  const subject = await findByRole('textbox', { name: 'Subject' });
  await user.clear(subject);
  await user.type(subject, 'New reset subject');
  await user.click(getByRole('button', { name: 'Finish' }));
  expect(await findByText('Saved')).toBeInTheDocument();
  expect(save).toHaveBeenCalledWith({
    'email-templates': expect.objectContaining({
      reset_password: expect.objectContaining({
        options: expect.objectContaining({ object: 'New reset subject' }),
      }),
      email_confirmation: expect.objectContaining({ display: 'Email.template.email_confirmation' }),
    }),
  });
});

describe('when the stored configuration lacks a template', () => {
  const emailConfirmation = {
    display: 'Email.template.email_confirmation',
    icon: 'check-square',
    options: {
      from: { name: 'Administration Panel', email: 'no-reply@strapi.io' },
      response_email: '',
      object: 'Account confirmation',
      message: 'Thank you for registering.',
    },
  };

  beforeEach(() => {
    server.use(
      http.get('*/users-permissions/email-templates', () =>
        HttpResponse.json({ email_confirmation: emailConfirmation })
      )
    );
  });

  it('opens an empty form for it, then the form of the next template on the first click', async () => {
    const { findByText, findByRole, getByRole, queryByRole, user } = render(<EmailTemplatesPage />);

    await user.click(await findByText('Reset password'));
    expect(await findByRole('textbox', { name: 'Subject' })).toHaveValue('');
    expect(getByRole('textbox', { name: 'Message' })).toHaveValue('');

    await user.click(getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(await findByText('Email address confirmation'));
    expect(await findByRole('textbox', { name: 'Subject' })).toHaveValue('Account confirmation');
  });

  it('saves the filled form next to the stored template', async () => {
    const save = vi.fn();
    server.use(
      http.put('*/users-permissions/email-templates', async ({ request }) => {
        save(await request.json());

        return HttpResponse.json({ ok: true });
      })
    );
    const { findByText, findByRole, getByRole, user } = render(<EmailTemplatesPage />);

    await user.click(await findByText('Reset password'));
    await user.type(await findByRole('textbox', { name: 'Shipper name' }), 'Support');
    await user.type(getByRole('textbox', { name: 'Shipper email' }), 'support@strapi.io');
    await user.type(getByRole('textbox', { name: 'Subject' }), 'Reset');
    await user.type(getByRole('textbox', { name: 'Message' }), 'Hello');
    await user.click(getByRole('button', { name: 'Finish' }));

    expect(await findByText('Saved')).toBeInTheDocument();
    expect(save).toHaveBeenCalledWith({
      'email-templates': {
        email_confirmation: emailConfirmation,
        reset_password: {
          options: {
            from: { name: 'Support', email: 'support@strapi.io' },
            object: 'Reset',
            message: 'Hello',
          },
        },
      },
    });
  });
});

it('shows the error page and a danger notification when the templates cannot be loaded', async () => {
  server.use(
    http.get('*/users-permissions/email-templates', () =>
      HttpResponse.json(
        {
          error: {
            status: 500,
            name: 'InternalServerError',
            message: 'Email templates could not be loaded',
            details: {},
          },
        },
        { status: 500 }
      )
    )
  );
  const { findByText, queryByText } = render(<EmailTemplatesPage />);
  expect(await findByText('Whoops! Something went wrong. Please, try again.')).toBeInTheDocument();
  expect(
    (await findByText('Email templates could not be loaded')).closest('[role="alert"]')
  ).toBeInTheDocument();
  expect(queryByText('Reset password')).not.toBeInTheDocument();
});
