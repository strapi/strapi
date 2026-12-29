/**
 * Every export of the original design system. The ones below replace those of the same name: a named
 * export has priority over `export *`.
 */
export * from '@strapi/design-system-base';

export { DesignSystemProvider } from './DesignSystemProvider';
export { darkTheme, lightTheme } from './theme';

export { Alert } from './components/Alert';
export * as Avatar from './components/Avatar';
export { Button, IconButton, IconButtonGroup, LinkButton } from './components/Button';
export { Checkbox } from './components/Checkbox';
export { Badge, Status, Tag } from './components/Chip';
export * as Dialog from './components/Dialog';
export { Loader } from './components/Loader';
export * as Menu from './components/Menu';
export * as Modal from './components/Modal';
export * as Popover from './components/Popover';
export { ProgressBar } from './components/ProgressBar';
export * as Radio from './components/Radio';
export { CrumbSimpleMenu, MenuItem, SimpleMenu } from './components/SimpleMenu';
export { Switch } from './components/Switch';
export { RawTbody, RawThead, RawTr, Tbody, Thead, Tr } from './components/Table';
export * as Tabs from './components/Tabs';
export { Tooltip } from './components/Tooltip';
