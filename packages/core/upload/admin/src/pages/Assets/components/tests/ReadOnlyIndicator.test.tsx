import { render, screen } from '@tests/utils';

import { ReadOnlyIndicator } from '../ReadOnlyIndicator';

describe('ReadOnlyIndicator', () => {
  it('shows a lock on read-only items only', () => {
    const { rerender } = render(<ReadOnlyIndicator readOnly />);

    expect(screen.getByLabelText('Read-only')).toBeInTheDocument();

    rerender(<ReadOnlyIndicator />);

    expect(screen.queryByLabelText('Read-only')).not.toBeInTheDocument();
  });

  it('names the lock with the reason the server sends, and shows it on hover', async () => {
    const reason = 'Central files are managed in the Control center.';
    const { user } = render(<ReadOnlyIndicator readOnly reason={reason} />);

    const lock = screen.getByLabelText(reason);

    await user.hover(lock);

    expect(await screen.findByRole('tooltip', { name: reason })).toBeInTheDocument();
  });
});
