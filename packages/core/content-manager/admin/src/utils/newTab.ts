import type * as React from 'react';

/**
 * Opens an admin page in a new tab. The browser copies this tab's `sessionStorage` to it, where a
 * plugin can keep the tab's context (such as a space), and the new tab gets no handle on this one.
 */
const openInNewTab = (href: string) => {
  const tab = window.open(href, '_blank');

  if (tab) {
    tab.opener = null;
  }
};

/**
 * `onClick` of a `target="_blank"` admin link, so a plain click opens it with `openInNewTab`.
 * A Ctrl, Cmd or Shift click keeps what the browser does, which copies no `sessionStorage`.
 */
const openLinkInNewTab = (event: React.MouseEvent<HTMLElement>) => {
  const link = event.currentTarget;

  if (
    !(link instanceof HTMLAnchorElement) ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }

  event.preventDefault();
  openInNewTab(link.href);
};

export { openInNewTab, openLinkInNewTab };
