import React, { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  label?: string;
  children?: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/** Catches render errors so a bug shows a message instead of a blank panel. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = { error: null };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[Agent Pool] ${this.props.label ?? 'UI'} crashed:`, error, info.componentStack);
  }

  public render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="ap-error-boundary">
        <h2>{this.props.label ?? 'Agent Pool'} hit an error</h2>
        <pre>{error.message}</pre>
        <button type="button" onClick={() => this.setState({ error: null })}>
          Retry
        </button>
      </div>
    );
  }
}
