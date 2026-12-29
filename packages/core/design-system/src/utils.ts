import * as React from 'react';

/** Joins class names, and skips the ones that do not apply. */
export const cx = (...names: Array<string | false | null | undefined>): string =>
  names.filter(Boolean).join(' ');

/**
 * Gives each child the props that `getProps` returns for its position. Text and fragments are left
 * as they are: React does not allow props on a fragment.
 */
export const mapElements = (
  children: React.ReactNode,
  getProps: (index: number) => Record<string, unknown>
) =>
  React.Children.toArray(children).map((child, index) =>
    React.isValidElement(child) && child.type !== React.Fragment
      ? React.cloneElement(child, getProps(index))
      : child
  );
