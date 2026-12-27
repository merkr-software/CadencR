import { describe, expect, it } from "vitest";
import { getDisplayMode } from "@/components/agent-session/meta-bar-codex-modes";
import { activeProviderMode } from "./active-provider-mode";
import { PROVIDER_IDS } from "./providers";

const codex = { providerId: PROVIDER_IDS.CODEX_CLI, permissionMode: "ask" } as const;

describe("activeProviderMode", () => {
  it("shows the read-only mode a session was given, though nobody can pick it", () => {
    const active = activeProviderMode({ ...codex, accessMode: "default" });
    expect(active).toMatchObject({ id: "ask", risk: "read" });
    expect(getDisplayMode(active, codex.providerId, "ask")?.label).toBe("Read-only");
  });

  it("stops promising a sandbox that full access lifts", () => {
    const active = activeProviderMode({ ...codex, accessMode: "fullAccess" });
    expect(active?.id).toBe("default");
    expect(getDisplayMode(active, codex.providerId, "ask")?.label).toBe("Default");
  });

  it("keeps a picked mode under full access", () => {
    const plan = { ...codex, permissionMode: "plan", accessMode: "fullAccess" } as const;
    expect(activeProviderMode(plan)?.id).toBe("plan");
  });
});
