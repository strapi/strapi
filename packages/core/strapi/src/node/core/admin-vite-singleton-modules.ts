/**
 * Modules that must resolve to a single runtime instance in the admin bundle.
 *
 * CodeMirror extensions rely on `instanceof` checks internally, so the JSON custom
 * field (JSONInput) crashes if @codemirror/state (or its siblings) is duplicated
 * between @strapi/design-system, @codemirror/lang-json and @uiw/react-codemirror
 *
 * The Radix overlay packages keep the state shared by all open layers in module scope: the
 * `pointer-events` value to restore on the body, the stack of focus traps and the focus guard
 * count. When a menu and the dialog it opens load different copies, the dialog saves the
 * `pointer-events: none` set by the menu and restores it on close, and the admin no longer
 * reacts to clicks (#28531). A plugin or app dependency on another Radix version is enough for
 * the package manager to nest several copies.
 *
 * They are all resolved from @strapi/design-system's closure — the real
 * consumer that also externalizes them — and forced onto a single copy.
 *
 * @internal
 */
export const ADMIN_VITE_SINGLETON_MODULES = [
  '@codemirror/state',
  '@codemirror/view',
  '@codemirror/language',
  '@codemirror/lang-json',
  '@codemirror/commands',
  '@codemirror/lint',
  '@uiw/react-codemirror',
  '@radix-ui/react-dismissable-layer',
  '@radix-ui/react-focus-scope',
  '@radix-ui/react-focus-guards',
] as const;

export type AdminViteSingletonModule = (typeof ADMIN_VITE_SINGLETON_MODULES)[number];
