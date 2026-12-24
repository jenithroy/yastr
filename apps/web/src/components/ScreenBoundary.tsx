import { Component, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button, Card, EmptyState } from './ui';

/** Contains a rendering failure to the current screen so navigation keeps working. */
export class ScreenBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Card>
        <EmptyState
          icon={AlertTriangle}
          title="This screen could not be displayed"
          action={
            <Button variant="outline" size="sm" onClick={() => this.setState({ failed: false })}>
              Try again
            </Button>
          }
        >
          The rest of the workspace still works. Your data has not been changed.
        </EmptyState>
      </Card>
    );
  }
}
