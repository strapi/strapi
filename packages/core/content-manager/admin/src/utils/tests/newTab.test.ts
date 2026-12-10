import type * as React from 'react';

import { openInNewTab, openLinkInNewTab } from '../newTab';

const mockOpen = () => {
  const tab = { opener: window } as unknown as Window;
  const open = jest.spyOn(window, 'open').mockReturnValue(tab);

  return { open, tab };
};

const createLink = () => {
  const link = document.createElement('a');
  link.href = '/admin/content-manager/collection-types/api::article.article/doc-a';

  return link;
};

const createClick = (
  currentTarget: HTMLElement,
  init: Partial<React.MouseEvent<HTMLElement>> = {}
) => {
  const preventDefault = jest.fn();
  const event = {
    currentTarget,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    preventDefault,
    ...init,
  } as unknown as React.MouseEvent<HTMLElement>;

  return { event, preventDefault };
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('openInNewTab', () => {
  it('opens the page with an opener, so the browser copies sessionStorage, then drops it', () => {
    const { open, tab } = mockOpen();

    openInNewTab('/admin/content-manager');

    // A `noopener` or `noreferrer` feature would stop the copy
    expect(open).toHaveBeenCalledWith('/admin/content-manager', '_blank');
    expect(tab.opener).toBeNull();
  });

  it('does nothing more when the browser blocks the tab', () => {
    jest.spyOn(window, 'open').mockReturnValue(null);

    expect(() => openInNewTab('/admin/content-manager')).not.toThrow();
  });
});

describe('openLinkInNewTab', () => {
  it('opens a plain click on the link with openInNewTab', () => {
    const { open, tab } = mockOpen();
    const link = createLink();
    const { event, preventDefault } = createClick(link);

    openLinkInNewTab(event);

    expect(preventDefault).toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(link.href, '_blank');
    expect(tab.opener).toBeNull();
  });

  it.each([
    ['a Cmd click', { metaKey: true }],
    ['a Ctrl click', { ctrlKey: true }],
    ['a Shift click', { shiftKey: true }],
    ['an Alt click', { altKey: true }],
    ['another button', { button: 1 }],
    ['a click already handled', { defaultPrevented: true }],
  ])('leaves %s to the browser', (_name, init) => {
    const { open } = mockOpen();
    const { event, preventDefault } = createClick(createLink(), init);

    openLinkInNewTab(event);

    expect(preventDefault).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('leaves an element that is not a link to the browser', () => {
    const { open } = mockOpen();
    const { event, preventDefault } = createClick(document.createElement('button'));

    openLinkInNewTab(event);

    expect(preventDefault).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});
