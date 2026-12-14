import { render, screen } from '@tests/utils';

import { AssetSelectionProvider, useAssetSelection } from '../useAssetSelection';

import type { ItemKey } from '../../utils/selection';

const ORDERED_KEYS: ItemKey[] = ['folder:1', 'asset:1', 'asset:2', 'asset:3'];

const Harness = () => {
  const { selectedKeys, toggle, selectRange, selectAll, selectOnly, getSelectability, clear } =
    useAssetSelection();

  return (
    <>
      <p>selected: {[...selectedKeys].sort().join(',') || 'none'}</p>
      <p>selectability: {ORDERED_KEYS.map((key) => `${key}=${getSelectability(key)}`).join(',')}</p>
      <button onClick={() => toggle('asset:2')}>Toggle asset 2</button>
      <button onClick={() => toggle('asset:1')}>Toggle asset 1</button>
      <button onClick={() => selectRange(ORDERED_KEYS, 'asset:3')}>Range to asset 3</button>
      <button onClick={() => selectRange(ORDERED_KEYS, 'asset:2')}>Range to asset 2</button>
      <button onClick={() => selectAll(ORDERED_KEYS)}>Select all</button>
      <button onClick={() => selectOnly('asset:2')}>Select only asset 2</button>
      <button onClick={clear}>Clear</button>
    </>
  );
};

const setup = () =>
  render(
    <AssetSelectionProvider readOnlyKeys={new Set<ItemKey>(['asset:2'])}>
      <Harness />
    </AssetSelectionProvider>
  );

describe('AssetSelectionProvider | read-only items', () => {
  it('locks the checkbox of read-only items only, without dimming them', async () => {
    setup();

    expect(
      await screen.findByText(
        'selectability: folder:1=enabled,asset:1=enabled,asset:2=locked,asset:3=enabled'
      )
    ).toBeInTheDocument();
  });

  it('never selects a read-only item, whatever the path', async () => {
    const { user } = setup();

    await user.click(screen.getByRole('button', { name: 'Toggle asset 2' }));
    await user.click(screen.getByRole('button', { name: 'Select only asset 2' }));
    await user.click(screen.getByRole('button', { name: 'Range to asset 2' }));

    expect(screen.getByText('selected: none')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Select all' }));

    expect(screen.getByText('selected: asset:1,asset:3,folder:1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await user.click(screen.getByRole('button', { name: 'Toggle asset 1' }));
    await user.click(screen.getByRole('button', { name: 'Range to asset 3' }));

    expect(screen.getByText('selected: asset:1,asset:3')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Range to asset 2' }));

    expect(screen.getByText('selected: asset:1,asset:3')).toBeInTheDocument();
  });

  it('drops an item from the selection when it becomes read-only', async () => {
    const { user, rerender } = render(
      <AssetSelectionProvider readOnlyKeys={new Set<ItemKey>()}>
        <Harness />
      </AssetSelectionProvider>
    );

    await user.click(screen.getByRole('button', { name: 'Toggle asset 1' }));
    await user.click(screen.getByRole('button', { name: 'Toggle asset 2' }));
    expect(screen.getByText('selected: asset:1,asset:2')).toBeInTheDocument();

    // A refetch now sends asset 2 as read-only
    rerender(
      <AssetSelectionProvider readOnlyKeys={new Set<ItemKey>(['asset:2'])}>
        <Harness />
      </AssetSelectionProvider>
    );

    expect(await screen.findByText('selected: asset:1')).toBeInTheDocument();
  });
});
