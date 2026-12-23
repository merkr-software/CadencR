import { Component, StrictMode, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { CadencrProvider } from "@cadencr/tab-sdk/react";

import { Failure } from "./bits";
import { asTicketError } from "./errors";
import { RowsSkeleton } from "./TicketRows";
import "./styles.css";

/** A failed render says so and can start over, instead of leaving a blank page. */
class Recover extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: unknown } {
    return { error };
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <Failure
        error={asTicketError(error)}
        tool="This page"
        onRetry={() => this.setState({ error: null })}
      />
    );
  }
}

export function mount(page: ReactElement): void {
  const root = document.getElementById("root");
  if (!root) throw new Error("index.html is missing #root");
  createRoot(root).render(
    <StrictMode>
      <CadencrProvider
        fallback={<RowsSkeleton />}
        errorFallback={(error) => (
          <p role="alert" className="p-6 text-sm text-destructive">
            {error.message}
          </p>
        )}
      >
        <main className="h-full bg-background text-sm text-foreground">
          <Recover>{page}</Recover>
        </main>
      </CadencrProvider>
    </StrictMode>,
  );
}
