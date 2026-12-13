import { vi } from "vitest";
import * as api from "@/api/generated";

// Exercise the boundary and the renderer bridge without sending a diagnostic.
export function mockDiagnosticDelivery() {
  const send = vi.spyOn(api, "ingestDiagnostic").mockResolvedValue(undefined);
  return () => send.mockRestore();
}
