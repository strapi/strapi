import { within } from '@testing-library/react';
import { render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { mockStepUp } from '../../../../../../components/StepUp/tests/stepUpHandlers';
import { UserLockStatus } from '../UserLockStatus';

const renderLock = (props: Partial<React.ComponentProps<typeof UserLockStatus>> = {}) =>
  render(<UserLockStatus userId={3} lockedAt="2026-02-01T00:00:00.000Z" canUpdate {...props} />);

/** The acting administrator has an authenticator app, so the step-up asks for a code. */
const confirmWithStepUp = async (user: ReturnType<typeof renderLock>['user']) => {
  const dialog = await screen.findByRole('alertdialog');
  await user.type(await within(dialog).findByLabelText(/Authentication code/), '123456');
  await user.click(within(dialog).getByRole('button', { name: 'Unlock' }));
};

describe('UserLockStatus', () => {
  let stepUp: ReturnType<typeof mockStepUp>['record'];

  beforeEach(() => {
    const mock = mockStepUp();
    stepUp = mock.record;
    server.use(...mock.handlers);
  });

  it('shows a Locked badge, since when, and the single sign-on caveat', async () => {
    renderLock();

    expect(await screen.findByText('Locked')).toBeInTheDocument();
    expect(screen.getByText(/^Locked for password login since/)).toBeInTheDocument();
    expect(screen.getByText(/Single sign-on logins are not affected/)).toBeInTheDocument();
  });

  it('confirms, steps up for this user, unlocks the account, says so and tells the page', async () => {
    const calls: string[] = [];
    const headers: Array<string | null> = [];
    const onUnlocked = jest.fn();
    server.use(
      http.post('/admin/mfa/users/:id/unlock', ({ params, request }) => {
        calls.push(String(params.id));
        headers.push(request.headers.get('X-Strapi-Reauth'));
        return new HttpResponse(null, { status: 204 });
      })
    );
    const { user } = renderLock({ onUnlocked });

    await user.click(await screen.findByRole('button', { name: 'Unlock' }));
    expect(await screen.findByText('Unlock this account?')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
    await confirmWithStepUp(user);

    await waitFor(() => expect(calls).toEqual(['3']));
    // The token names the user it unlocks
    expect(stepUp.bodies).toEqual([
      { action: 'mfa.users.unlock', subjectId: 3, method: 'totp', code: '123456' },
    ]);
    expect(headers).toEqual(['step-up-token-1']);
    expect(await screen.findByText('Account unlocked.')).toBeInTheDocument();
    expect(onUnlocked).toHaveBeenCalled();
  });

  it('says why an unlock failed', async () => {
    const onUnlocked = jest.fn();
    server.use(
      http.post('/admin/mfa/users/:id/unlock', () =>
        HttpResponse.json(
          {
            error: {
              status: 500,
              name: 'InternalServerError',
              message: 'Unlock refused',
              details: {},
            },
          },
          { status: 500 }
        )
      )
    );
    const { user } = renderLock({ onUnlocked });

    await user.click(await screen.findByRole('button', { name: 'Unlock' }));
    await confirmWithStepUp(user);

    expect(await screen.findByText('Unlock refused')).toBeInTheDocument();
    expect(screen.queryByText('Account unlocked.')).not.toBeInTheDocument();
    expect(onUnlocked).not.toHaveBeenCalled();
  });

  it('steps up a single sign-on administrator on a recent login', async () => {
    const mock = mockStepUp({ methods: ['recent-login'] });
    server.use(
      ...mock.handlers,
      http.post('/admin/mfa/users/:id/unlock', () => new HttpResponse(null, { status: 204 }))
    );
    const { user } = renderLock();

    await user.click(await screen.findByRole('button', { name: 'Unlock' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(await within(dialog).findByText(/You signed in a few minutes ago/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Unlock' }));

    expect(await screen.findByText('Account unlocked.')).toBeInTheDocument();
    expect(mock.record.bodies).toEqual([
      { action: 'mfa.users.unlock', subjectId: 3, method: 'recent-login' },
    ]);
  });

  it('shows the lock read-only, with no Unlock, without the update permission', async () => {
    renderLock({ canUpdate: false });

    expect(await screen.findByText('Locked')).toBeInTheDocument();
    expect(screen.getByText(/^Locked for password login since/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unlock' })).not.toBeInTheDocument();
  });
});
