import * as React from 'react';

interface PluginErrorBoundaryProps {
  /** Named in the error message, for example `menu "spaces"` */
  name: string;
  children: React.ReactNode;
}

interface PluginErrorBoundaryState {
  hasError: boolean;
}

/**
 * Hides a plugin's part of the main navigation when it fails to render, so a broken plugin does
 * not take the whole admin down
 */
class PluginErrorBoundary extends React.Component<
  PluginErrorBoundaryProps,
  PluginErrorBoundaryState
> {
  state: PluginErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): PluginErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    console.error(`The main navigation ${this.props.name} failed to render and is hidden.`, error);
  }

  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

export { PluginErrorBoundary };
