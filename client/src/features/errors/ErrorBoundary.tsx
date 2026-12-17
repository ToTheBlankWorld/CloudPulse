import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RotateCw, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/** Last-resort UI boundary: shows a recoverable error screen instead of a blank page. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled UI error', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="grid min-h-dvh place-items-center px-5">
          <div role="alert" className="flex max-w-md flex-col items-center text-center">
            <p className="font-mono text-[11px] font-medium uppercase tracking-[0.2em] text-status-down">
              Application error
            </p>
            <div className="mt-5 grid size-12 place-items-center rounded-xl border border-status-down/25 bg-status-down/10 text-status-down">
              <TriangleAlert className="size-5" aria-hidden />
            </div>
            <h1 className="mt-5 text-xl font-semibold tracking-tight text-foreground">
              Something went wrong
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              An unexpected error interrupted this page. Your monitoring keeps running on the
              server — reload to pick up where you left off.
            </p>
            <Button className="mt-6" size="sm" onClick={() => window.location.reload()}>
              <RotateCw aria-hidden /> Reload CloudPulse
            </Button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
