// A page that crashed shows what happened and a way back, instead of a blank
// app.
import { CircleX, RotateCw } from 'lucide-react';
import { Component, type ReactNode } from 'react';
import { Button, Callout } from './ui.tsx';

/**
 * Keeps one broken page from blanking the whole app: shows the error instead.
 * Keyed by route by the caller, so navigating away resets it.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page">
        <Callout tone="err" icon={CircleX}>
          This page failed to load: {this.state.error.message}
          <div className="faint" style={{ marginTop: 6 }}>
            If the app was just updated, restart it (close its window and start it again), then reload.
          </div>
        </Callout>
        <div>
          <Button icon={RotateCw} onClick={() => location.reload()}>
            Reload
          </Button>
        </div>
      </div>
    );
  }
}
