import { fireEvent, render, screen, server, waitFor } from '@tests/utils';

import { mockStepUp } from '../../../../../../components/StepUp/tests/stepUpHandlers';
import { ConfirmDowngradeDialog } from '../ConfirmDowngradeDialog';

import type { ReauthMethod } from '../../../../../../../../shared/contracts/mfa';

const renderDialog = (
  props: Partial<React.ComponentProps<typeof ConfirmDowngradeDialog>> = {},
  methods: ReauthMethod[] = ['totp', 'recovery']
) => {
  const { handlers, record } = mockStepUp({ methods });
  server.use(...handlers);
  const onConfirm = jest.fn().mockResolvedValue(undefined);
  const onClose = jest.fn();
  const utils = render(
    <ConfirmDowngradeDialog open onClose={onClose} onConfirm={onConfirm} {...props} />
  );
  return { ...utils, onConfirm: (props.onConfirm as jest.Mock) ?? onConfirm, onClose, record };
};

describe('ConfirmDowngradeDialog', () => {
  it('asks an enrolled caller for a second factor, not the password', async () => {
    renderDialog();

    expect(
      screen.getByRole('alertdialog', { name: 'Lower two-factor requirements?' })
    ).toBeInTheDocument();
    expect(await screen.findByLabelText('Authentication code*')).toHaveAttribute(
      'autocomplete',
      'one-time-code'
    );
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lower requirements' })).toBeDisabled();
  });

  it('spends a security-settings.downgrade step-up by default and hands over its token', async () => {
    const { user, onConfirm, record } = renderDialog();

    await user.type(await screen.findByLabelText('Authentication code*'), ' 123456 ');
    fireEvent.click(screen.getByRole('button', { name: 'Lower requirements' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('step-up-token-1'));
    expect(record.bodies).toEqual([
      { action: 'security-settings.downgrade', method: 'totp', code: '123456' },
    ]);
  });

  it('asks a caller with no second factor for the password', async () => {
    const { user, onConfirm, record } = renderDialog({}, ['password']);

    expect(screen.queryByLabelText('Authentication code*')).not.toBeInTheDocument();
    await user.type(await screen.findByLabelText('Your password*'), 'Testing123!');
    fireEvent.click(screen.getByRole('button', { name: 'Lower requirements' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('step-up-token-1'));
    expect(record.bodies[0]).toMatchObject({ method: 'password', password: 'Testing123!' });
  });

  /** No more exemption: an SSO-only administrator steps up on a recent login. */
  it('steps up a single sign-on caller on a recent login, with nothing to type', async () => {
    const { onConfirm, record } = renderDialog({ confirmLabel: 'Disable' }, ['recent-login']);

    expect(await screen.findByText(/You signed in a few minutes ago/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Disable' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('step-up-token-1'));
    expect(record.bodies[0]).toEqual({
      action: 'security-settings.downgrade',
      method: 'recent-login',
    });
  });

  it('names the user acted on for an action on another user', async () => {
    const { user, onConfirm, record } = renderDialog({
      action: 'mfa.users.reset',
      subjectId: 7,
    });

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Lower requirements' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    expect(record.bodies[0]).toEqual({
      action: 'mfa.users.reset',
      subjectId: 7,
      method: 'totp',
      code: '123456',
    });
  });

  it('shows the returned error and stays open, ready for a new step-up', async () => {
    const onConfirm = jest.fn().mockResolvedValue('Someone else changed the settings.');
    const { user, onClose } = renderDialog({ onConfirm });

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Lower requirements' }));

    // The design system's permanent `#live-region-alert` node always carries `role="alert"`, even
    // empty, so assert on text instead.
    expect(await screen.findByText('Someone else changed the settings.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    // The token is spent: the next try takes a fresh code
    expect(screen.getByLabelText('Authentication code*')).toHaveValue('');
  });

  it('keeps the confirm button disabled until a 6+ character code is present', async () => {
    const { user } = renderDialog();

    await user.type(await screen.findByLabelText('Authentication code*'), '12345');
    expect(screen.getByRole('button', { name: 'Lower requirements' })).toBeDisabled();
    await user.type(screen.getByLabelText('Authentication code*'), '6');
    expect(screen.getByRole('button', { name: 'Lower requirements' })).toBeEnabled();
  });

  it('does not submit twice for one click and Enter racing each other', async () => {
    let resolve!: (v: undefined) => void;
    const onConfirm = jest.fn(() => new Promise<undefined>((r) => (resolve = r)));
    const { user, record } = renderDialog({ onConfirm });

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Lower requirements' }));
    fireEvent.submit(screen.getByRole('button', { name: 'Lower requirements' }).closest('form')!);

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(record.bodies).toHaveLength(1);
    resolve(undefined);
  });

  it('calls onClose on Cancel and steps up for nothing', async () => {
    const { user, onClose, record } = renderDialog();

    await user.type(await screen.findByLabelText('Authentication code*'), '123456');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalled();
    expect(record.bodies).toHaveLength(0);
  });

  it('renders the caller-supplied title, description and button instead of the defaults', async () => {
    renderDialog({
      title: 'Turn passkeys off?',
      description: '4 passkeys stop being accepted at login.',
      confirmLabel: 'Disable',
    });

    expect(screen.getByRole('alertdialog', { name: 'Turn passkeys off?' })).toBeInTheDocument();
    expect(screen.getByText('4 passkeys stop being accepted at login.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disable' })).toBeInTheDocument();
    // the step-up is unaffected by the copy override
    expect(await screen.findByLabelText('Authentication code*')).toBeInTheDocument();
  });
});
