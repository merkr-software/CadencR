import { Component, type ErrorInfo, type ReactNode } from "react";
import { VisualError } from "@/components/visuals/VisualStatus";
import { translateUi } from "@/lib/i18n/ui";

interface UiErrorBoundaryProps {
  /** A new spec gets a fresh attempt. */
  resetKey: string;
  children: ReactNode;
}

interface UiErrorBoundaryState {
  error: Error | null;
  resetKey: string;
}

/**
 * Keeps a widget that throws while rendering from taking the transcript down
 * with it: the failure shows in its place (the fence's source stays one
 * click away in its chrome) and clears when the spec changes.
 */
export class UiErrorBoundary extends Component<UiErrorBoundaryProps, UiErrorBoundaryState> {
  state: UiErrorBoundaryState = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<UiErrorBoundaryState> {
    return { error };
  }

  static getDerivedStateFromProps(
    props: UiErrorBoundaryProps,
    state: UiErrorBoundaryState,
  ): Partial<UiErrorBoundaryState> | null {
    return props.resetKey === state.resetKey ? null : { error: null, resetKey: props.resetKey };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("cadencr-ui widget failed to render", error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <VisualError
          message={translateUi(
            "conversation.stream.generativeUi.renderFailed",
            "The interactive UI failed to render: {{error}}",
            { error: this.state.error.message },
          )}
        />
      );
    }
    return this.props.children;
  }
}
