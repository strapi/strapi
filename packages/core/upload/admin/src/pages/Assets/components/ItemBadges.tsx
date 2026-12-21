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
export const addItemBadge = ({ pluginId, Component }: ItemBadge): (() => void) => {
  const entry = { pluginId, Component };
  badges = badges.some((badge) => badge.pluginId === pluginId)
    ? badges.map((badge) => (badge.pluginId === pluginId ? entry : badge))
    : [...badges, entry];

  return () => {
    badges = badges.filter((badge) => badge !== entry);
  };
};

/** The registered badges of one file or folder, with no wrapper, so a badge that renders nothing leaves no gap */
export const ItemBadges = (props: ItemBadgeProps) =>
  badges.map(({ pluginId, Component }) => <Component key={pluginId} {...props} />);
