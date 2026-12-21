import type { File } from '../../../../../shared/contracts/files';
import type { Folder } from '../../../../../shared/contracts/folders';

export type ItemBadgeProps = { kind: 'file'; item: File } | { kind: 'folder'; item: Folder };

interface ItemBadge {
  pluginId: string;
  Component: React.ComponentType<ItemBadgeProps>;
}

let badges: ItemBadge[] = [];

/**
 * Registers a badge that plugins show next to the name of each file and folder
 * Registering the same pluginId again replaces the badge; the returned function removes it
 */
export const addItemBadge = (badge: ItemBadge): (() => void) => {
  const { pluginId, Component } = badge;

  if (typeof pluginId !== 'string' || !pluginId) {
    throw new Error(
      `Expected the \`pluginId\` passed to \`unstable_addItemBadge\` to be a non-empty string, but received ${String(pluginId)}`
    );
  }

  // `React.memo` and `React.forwardRef` components are objects
  if (typeof Component !== 'function' && (typeof Component !== 'object' || Component === null)) {
    throw new Error(
      `Expected the \`Component\` passed to \`unstable_addItemBadge\` to be a React component, but received ${String(Component)}`
    );
  }

  const entry = { pluginId, Component };
  badges = badges.some((b) => b.pluginId === pluginId)
    ? badges.map((b) => (b.pluginId === pluginId ? entry : b))
    : [...badges, entry];

  return () => {
    badges = badges.filter((b) => b !== entry);
  };
};

/** The registered badges of one file or folder, with no wrapper, so a badge that renders nothing leaves no gap */
export const ItemBadges = (props: ItemBadgeProps) =>
  badges.map(({ pluginId, Component }) => <Component key={pluginId} {...props} />);
