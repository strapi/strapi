import { fireEvent } from '@testing-library/react';
import { render, server } from '@tests/utils';
import { http, HttpResponse } from 'msw';
import { Route, Routes, useLocation } from 'react-router-dom';

import { ResetPassword } from '../ResetPassword';

const FIELD_LABELS = ['Password', 'Confirm Password'];

const LocationProbe = () => {
  const { pathname, state } = useLocation();
  return <pre>{JSON.stringify({ pathname, state })}</pre>;
};

describe('ResetPassword', () => {
  it('renders correctly', () => {
    const { getByRole, getByLabelText } = render(<ResetPassword />, {
      initialEntries: [{ search: '?code=test' }],
    });

    expect(getByRole('heading', { name: 'Reset password' })).toBeInTheDocument();

    FIELD_LABELS.forEach((label) => {
      expect(getByLabelText(new RegExp(`^${label}`, 'i'))).toBeInTheDocument();
    });

    expect(getByRole('button', { name: 'Change password' })).toBeInTheDocument();
    expect(getByRole('link', { name: 'Ready to sign in?' })).toBeInTheDocument();
  });

  describe('validation', () => {
    it('should fail if we do not fill the confirm password field', async () => {
      const { getByRole, findByText, getByLabelText, user } = render(<ResetPassword />, {
        initialEntries: [{ search: '?code=test' }],
      });

      await user.type(getByLabelText('Password*'), 'Testing123!');

      fireEvent.click(getByRole('button', { name: 'Change password' }));

      expect(await findByText('Passwords must match')).toBeInTheDocument();
    });

    it('should fail if we do not fill in the password field', async () => {
      const { getByRole, findByText, getByLabelText, user } = render(<ResetPassword />, {
        initialEntries: [{ search: '?code=test' }],
      });

      await user.type(getByLabelText('Confirm Password*'), 'Testing123!');

      fireEvent.click(getByRole('button', { name: 'Change password' }));

      expect(await findByText('Password must be at least 8 characters')).toBeInTheDocument();
      expect(await findByText('Passwords must match')).toBeInTheDocument();
    });

    it('should fail if the passwords do not match', async () => {
      const { getByRole, findByText, getByLabelText, user } = render(<ResetPassword />, {
        initialEntries: [{ search: '?code=test' }],
      });

      await user.type(getByLabelText('Password*'), 'Testing123!');
      await user.type(getByLabelText('Confirm Password*'), 'Testing1234!');

      fireEvent.click(getByRole('button', { name: 'Change password' }));

      expect(await findByText('Passwords must match')).toBeInTheDocument();
    });

    it('should fail if the password is too short', async () => {
      const { getByRole, findByText, getByLabelText, user } = render(<ResetPassword />, {
        initialEntries: [{ search: '?code=test' }],
      });

      await user.type(getByLabelText('Password*'), 'aA1!');
      await user.type(getByLabelText('Confirm Password*'), 'aA1!');

      fireEvent.click(getByRole('button', { name: 'Change password' }));

      expect(await findByText('Password must be at least 8 characters')).toBeInTheDocument();
    });

    it('should fail if the password is too long', async () => {
      const { getByRole, findByText, getByLabelText, user } = render(<ResetPassword />, {
        initialEntries: [{ search: '?code=test' }],
      });

      await user.type(getByLabelText('Password*'), 'aA1!' + 'a'.repeat(70));
      await user.type(getByLabelText('Confirm Password*'), 'aA1!' + 'a'.repeat(70));

      fireEvent.click(getByRole('button', { name: 'Change password' }));

      expect(await findByText('Password must be less than 73 bytes')).toBeInTheDocument();
    });

    it.each([
      ['PASSWORD123!', 'Password must contain at least 1 lowercase letter'],
      ['password123!', 'Password must contain at least 1 uppercase letter'],
      ['Password!!', 'Password must contain at least 1 number'],
    ])('should display the strength error for %s', async (password, expectedMessage) => {
      const { getByRole, findByText, getByLabelText, user } = render(<ResetPassword />, {
        initialEntries: [{ search: '?code=test' }],
      });

      await user.type(getByLabelText('Password*'), password);
      await user.type(getByLabelText('Confirm Password*'), password);

      fireEvent.click(getByRole('button', { name: 'Change password' }));

      expect(await findByText(expectedMessage)).toBeInTheDocument();
    });
  });

  describe('second factor', () => {
    it('sends the user to /auth/mfa with the challenge in router state when reset-password answers mfaRequired', async () => {
      server.use(
        http.post('/admin/reset-password', () =>
          HttpResponse.json({
            data: {
              mfaRequired: true,
              challengeToken: 'a'.repeat(64),
              expiresIn: 300,
              trustedDeviceDays: 30,
              factors: { totp: true, passkey: true, recoveryCode: true },
            },
          })
        )
      );

      const { getByRole, getByLabelText, user, findByText } = render(
        <Routes>
          <Route path="/" element={<ResetPassword />} />
          <Route path="/auth/mfa" element={<LocationProbe />} />
        </Routes>,
        { initialEntries: [{ search: '?code=test' }] }
      );

      await user.type(getByLabelText('Password*'), 'Testing123!');
      await user.type(getByLabelText('Confirm Password*'), 'Testing123!');

      fireEvent.click(getByRole('button', { name: 'Change password' }));

      // the probe prints JSON.stringify({ pathname, state })
      expect(await findByText(/"pathname":"\/auth\/mfa"/)).toBeInTheDocument();
      expect(await findByText(/"rememberMe":false/)).toBeInTheDocument();
      expect(await findByText(/"trustedDeviceDays":30/)).toBeInTheDocument();
      expect(
        await findByText(/"factors":\{"totp":true,"passkey":true,"recoveryCode":true\}/)
      ).toBeInTheDocument();
      // no session was ever created on the challenge branch
      expect(window.localStorage.getItem('jwtToken')).toBeNull();
    });

    /** The server commits the new password, then refuses a session to the locked account. The
     * user must learn both, in their own language, and not be offered a form whose link is spent. */
    it('says the password changed but the account is locked when the reset lands on a locked account', async () => {
      server.use(
        http.post('/admin/reset-password', () =>
          HttpResponse.json(
            {
              error: {
                status: 403,
                name: 'PolicyError',
                message: 'Account locked: two-factor enrolment deadline passed',
                details: { code: 'MFA_LOCKED' },
              },
            },
            { status: 403 }
          )
        )
      );

      const { getByRole, getByLabelText, user, findByText, queryByRole } = render(
        <ResetPassword />,
        { initialEntries: [{ search: '?code=test' }] }
      );

      await user.type(getByLabelText('Password*'), 'Testing123!');
      await user.type(getByLabelText('Confirm Password*'), 'Testing123!');
      fireEvent.click(getByRole('button', { name: 'Change password' }));

      expect(
        await findByText(/Your password was changed, but this account is locked/)
      ).toBeInTheDocument();
      expect(queryByRole('button', { name: 'Change password' })).not.toBeInTheDocument();
      expect(getByRole('link', { name: 'Ready to sign in?' })).toBeInTheDocument();
    });
  });
});
