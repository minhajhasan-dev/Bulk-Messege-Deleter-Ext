import React from 'react';

type Props = { children: React.ReactNode };

type State = { hasError: boolean; error?: Error };

class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
    this.handleReset = this.handleReset.bind(this);
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars, class-methods-use-this
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // Keep the details in the side panel's DevTools console for bug reports.
    // eslint-disable-next-line no-console
    console.error('[Bulk Message Deleter]', error, info.componentStack);
  }

  handleReset() {
    this.setState({ hasError: false, error: undefined });
  }

  render() {
    const { hasError, error } = this.state;
    const { children } = this.props;

    if (hasError) {
      return (
        <div className="flex h-full flex-col items-start justify-center gap-2 p-6">
          <h1 className="text-base font-semibold">The panel hit an error</h1>
          <p className="text-sm text-muted">
            {error?.message || 'Unknown error'}. Try again; if it keeps happening, close and reopen
            the side panel.
          </p>
          <button type="button" onClick={this.handleReset} className="btn-primary mt-2">
            Try again
          </button>
        </div>
      );
    }

    return children as React.ReactElement;
  }
}

export default ErrorBoundary;
