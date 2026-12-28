import { useState } from 'react';

import { Images } from '@strapi/icons';
import { render, screen } from '@tests/utils';

import {
  addItemBadge,
  ItemBadges,
  type ItemBadgeDescription,
  type ItemBadgeProps,
} from '../components/ItemBadges';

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

// @ts-expect-error a badge has a text or an icon, not both
const mixed: ItemBadgeDescription = { label: 'Demo', text: 'AB', color: 'red', icon: <Images /> };

const textBadge = (label: string) => () => ({ label, text: 'AB', color: '#0000ff' });

describe('ItemBadges', () => {
  let removers: Array<() => void>;

  beforeEach(() => {
    removers = [];
  });

  afterEach(() => {
    removers.forEach((remove) => remove());
  });

  it('draws a text badge on its color, named by its label, with the label in a tooltip', async () => {
    removers.push(addItemBadge({ pluginId: 'demo', useBadge: textBadge('Demo') }));

    const { user } = render(<ItemBadges kind="file" item={asset} />);

    const badge = screen.getByRole('img', { name: 'Demo' });
    // Jest does not compile Tailwind, so this checks the classes that core adds
    expect(badge).toHaveClass('ms-1', 'size-5.5');
    expect(screen.getByText('AB')).toHaveStyle({ backgroundColor: '#0000ff' });
    // `text-[10px]/none` would draw the letters off centre
    expect(screen.getByText('AB')).toHaveClass('text-white', 'text-[10px]');

    await user.hover(badge);

    // The accessible name is an attribute, so the only `Demo` text is the tooltip
    // A modal turns off pointer events outside itself, and the tooltip must stay hoverable there
    expect(await screen.findByText('Demo')).toHaveClass('pointer-events-auto');
  });

  it('draws an icon badge of the same size, named by its label', () => {
    removers.push(
      addItemBadge({
        pluginId: 'demo',
        useBadge: () => ({ label: 'Demo', icon: <Images data-testid="demo-icon" /> }),
      })
    );

    render(<ItemBadges kind="file" item={asset} />);

    const badge = screen.getByRole('img', { name: 'Demo' });
    expect(badge).toContainElement(screen.getByTestId('demo-icon'));
    expect(badge).toHaveClass('ms-1', 'size-5.5');
  });

  it('draws the text of a description whose icon is undefined', () => {
    const description = { label: 'Demo', text: 'AB', color: '#0000ff', icon: undefined };
    removers.push(addItemBadge({ pluginId: 'demo', useBadge: () => description }));

    render(<ItemBadges kind="file" item={asset} />);

    expect(screen.getByRole('img', { name: 'Demo' })).toHaveTextContent('AB');
  });

  it('adds no element for a null description', () => {
    removers.push(addItemBadge({ pluginId: 'demo', useBadge: () => null }));

    render(
      <div data-testid="row">
        <ItemBadges kind="file" item={asset} />
      </div>
    );

    expect(screen.getByTestId('row')).toBeEmptyDOMElement();
  });

  it('adds no element for an invalid description, and warns once per plugin', () => {
    const invalidDescriptions: Record<string, unknown> = {
      'number-text': { label: 'Demo', text: 12, color: '#0000ff' },
      'empty-label': { label: '', text: 'AB', color: '#0000ff' },
      'blank-label': { label: '  ', text: 'AB', color: '#0000ff' },
      'empty-text': { label: 'Demo', text: '', color: '#0000ff' },
      'blank-text': { label: 'Demo', text: '  ', color: '#0000ff' },
      'long-text': { label: 'Demo', text: 'ABC', color: '#0000ff' },
      'no-color': { label: 'Demo', text: 'AB' },
      'empty-color': { label: 'Demo', text: 'AB', color: '' },
      'token-color': { label: 'Demo', text: 'AB', color: 'primary600' },
      'keyword-color': { label: 'Demo', text: 'AB', color: 'inherit' },
      'current-color': { label: 'Demo', text: 'AB', color: 'currentColor' },
      'transparent-color': { label: 'Demo', text: 'AB', color: 'transparent' },
      'var-color': { label: 'Demo', text: 'AB', color: 'var(--demo)' },
      // A component in place of an element makes React throw
      'component-icon': { label: 'Demo', icon: Images },
      'text-and-icon': mixed,
      'undefined-description': undefined,
      'false-description': false,
    };
    const pluginIds = Object.keys(invalidDescriptions);
    pluginIds.forEach((pluginId) => {
      removers.push(
        addItemBadge({
          pluginId,
          // The cast stands for a plugin in JavaScript, which has no type check
          useBadge: () => invalidDescriptions[pluginId] as ItemBadgeDescription,
        })
      );
    });

    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    // jsdom has no CSS.supports. Browsers also accept CSS-wide keywords and var() as a color
    Object.defineProperty(CSS, 'supports', {
      value: (property: string, value: string) => !['', 'primary600'].includes(value),
      configurable: true,
    });

    try {
      render(
        <div data-testid="row">
          <ItemBadges kind="file" item={asset} />
          <ItemBadges kind="file" item={{ ...asset, id: 2 }} />
        </div>
      );

      expect(screen.getByTestId('row')).toBeEmptyDOMElement();
      // Other code can warn too, such as React Router on the first render
      const badgeWarnings = warn.mock.calls.filter(([message]) =>
        String(message).startsWith('[unstable_addItemBadge]')
      );
      expect(badgeWarnings).toEqual(
        pluginIds.map((pluginId) => [expect.stringContaining(`"${pluginId}"`)])
      );
    } finally {
      warn.mockRestore();
      // @ts-expect-error the DOM types say it always exists
      delete CSS.supports;
    }
  });

  it('counts an emoji of several code points as one character', () => {
    removers.push(
      addItemBadge({
        pluginId: 'demo',
        useBadge: () => ({ label: 'Demo', text: '👩‍💻B', color: '#0000ff' }),
      })
    );

    render(<ItemBadges kind="file" item={asset} />);

    expect(screen.getByRole('img', { name: 'Demo' })).toHaveTextContent('👩‍💻B');
  });

  it('lets useBadge call hooks, and replaces or removes a mounted badge without touching the others', () => {
    const useFirstBadge = ({ kind, item }: ItemBadgeProps) => {
      const [label] = useState(`first ${kind} ${item.name}`);

      return { label, text: 'AB', color: '#0000ff' };
    };
    // Calls more hooks than the badge it replaces
    const useSecondBadge = ({ kind, item }: ItemBadgeProps) => {
      const [label] = useState(`second ${kind} ${item.name}`);
      const [text] = useState('CD');

      return { label, text, color: '#0000ff' };
    };
    const removeFirst = addItemBadge({ pluginId: 'demo', useBadge: useFirstBadge });
    removers.push(removeFirst);
    removers.push(addItemBadge({ pluginId: 'other', useBadge: textBadge('other') }));
    const { rerender } = render(<ItemBadges kind="file" item={asset} />);

    expect(screen.getByRole('img', { name: 'first file hero.png' })).toBeInTheDocument();
    const otherBadge = screen.getByRole('img', { name: 'other' });

    const removeSecond = addItemBadge({ pluginId: 'demo', useBadge: useSecondBadge });
    removers.push(removeSecond);
    // The remover of a replaced badge leaves its replacement alone
    removeFirst();
    rerender(<ItemBadges kind="file" item={asset} />);

    expect(screen.getByRole('img', { name: 'second file hero.png' })).toBeInTheDocument();

    removeSecond();
    rerender(<ItemBadges kind="file" item={asset} />);

    expect(screen.getAllByRole('img')).toHaveLength(1);
    expect(screen.getByRole('img', { name: 'other' })).toBe(otherBadge);
  });

  it('keeps registration order, and a plugin that registers again keeps its place', () => {
    removers.push(addItemBadge({ pluginId: 'demo', useBadge: textBadge('first') }));
    removers.push(addItemBadge({ pluginId: 'other', useBadge: textBadge('other') }));
    removers.push(addItemBadge({ pluginId: 'demo', useBadge: textBadge('second') }));
    // The remover of a replaced badge leaves its replacement alone
    removers[0]();

    render(<ItemBadges kind="file" item={asset} />);

    expect(screen.getAllByRole('img').map((badge) => badge.getAttribute('aria-label'))).toEqual([
      'second',
      'other',
    ]);
  });
});
