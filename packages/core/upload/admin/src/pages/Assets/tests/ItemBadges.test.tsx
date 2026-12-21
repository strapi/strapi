import { render, screen } from '@testing-library/react';

import { addItemBadge, ItemBadges, type ItemBadgeProps } from '../components/ItemBadges';

import type { File } from '../../../../../shared/contracts/files';

const asset: File = {
  id: 1,
  name: 'hero.png',
  hash: 'hash_1',
  ext: '.png',
  mime: 'image/png',
  url: '/uploads/hero.png',
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
};

const badge = (label: string) =>
  function ({ kind, item }: ItemBadgeProps) {
    return <span>{`${label} ${kind} ${item.name}`}</span>;
  };

describe('ItemBadges', () => {
  let removers: Array<() => void>;

  beforeEach(() => {
    removers = [];
  });

  afterEach(() => {
    removers.forEach((remove) => remove());
  });

  it('renders nothing when no badge is registered', () => {
    const { container } = render(<ItemBadges kind="file" item={asset} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('renders every badge with the kind and the item, in registration order', () => {
    removers.push(addItemBadge({ pluginId: 'demo', Component: badge('demo') }));
    removers.push(addItemBadge({ pluginId: 'other', Component: badge('other') }));

    render(<ItemBadges kind="file" item={asset} />);

    expect(screen.getAllByText(/hero\.png$/).map((node) => node.textContent)).toEqual([
      'demo file hero.png',
      'other file hero.png',
    ]);
  });

  it('replaces the badge of a plugin that registers again, in its place', () => {
    removers.push(addItemBadge({ pluginId: 'demo', Component: badge('first') }));
    removers.push(addItemBadge({ pluginId: 'other', Component: badge('other') }));
    removers.push(addItemBadge({ pluginId: 'demo', Component: badge('second') }));

    render(<ItemBadges kind="file" item={asset} />);

    expect(screen.getAllByText(/hero\.png$/).map((node) => node.textContent)).toEqual([
      'second file hero.png',
      'other file hero.png',
    ]);
  });

  it('renders nothing for a badge that renders nothing', () => {
    removers.push(addItemBadge({ pluginId: 'demo', Component: () => null }));

    const { container } = render(<ItemBadges kind="file" item={asset} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('removes a badge with the function it returns', () => {
    addItemBadge({ pluginId: 'demo', Component: badge('demo') })();

    const { container } = render(<ItemBadges kind="file" item={asset} />);

    expect(container).toBeEmptyDOMElement();
  });

  it.each([undefined, '', 42])('rejects %p as a pluginId', (pluginId) => {
    // The api is called from plugin JavaScript, so the input is not checked by the type system
    const input = { pluginId, Component: badge('demo') } as unknown as Parameters<
      typeof addItemBadge
    >[0];

    expect(() => addItemBadge(input)).toThrow(/pluginId/);
  });

  it.each([undefined, null, 'span', {}])('rejects %p as a Component', (Component) => {
    // The api is called from plugin JavaScript, so the input is not checked by the type system
    const input = { pluginId: 'demo', Component } as unknown as Parameters<typeof addItemBadge>[0];

    expect(() => addItemBadge(input)).toThrow(/Component/);
  });
});
