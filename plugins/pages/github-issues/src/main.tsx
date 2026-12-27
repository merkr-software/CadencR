import { Component, StrictMode, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { CadencrProvider } from "@cadencr/tab-sdk/react";

import { App } from "@/App";
import { asPageError } from "@/lib/errors";
import { newQueryClient, useFocusFollowsVisibility } from "@/lib/query-client";
import { Failure } from "@/ui/Failure";
import "@/styles.css";

/** A failed render says so and can start over, instead of leaving a blank page. */
class Recover extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: unknown } {
    return { error };
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return <Failure error={asPageError(error)} onRetry={() => this.setState({ error: null })} />;
  }
}

const queries = newQueryClient();

function Page(): ReactElement {
  useFocusFollowsVisibility();
  return <App />;
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");
// Cadencr holds the GitHub account and makes the requests: nothing to set up here.
createRoot(root).render(
  <StrictMode>
    <CadencrProvider
      fallback={null}
      errorFallback={(error) => (
        <p role="alert" className="p-6 text-sm text-destructive">
          {error.message}
        </p>
      )}
    >
      <QueryClientProvider client={queries}>
        <main className="h-full bg-background text-sm text-foreground">
          <Recover>
            <Page />
          </Recover>
        </main>
      </QueryClientProvider>
    </CadencrProvider>
  </StrictMode>,
);
