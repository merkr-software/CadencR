import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cadencrUiCatalog } from "@/lib/generative-ui/catalog";

/**
 * The service bundles the `cadencr-ui` guide (`/cadencr:ui` and the
 * `project_get_ui_catalog` MCP tool) from this file, generated from the
 * TypeScript catalog. `pnpm --filter @cadencr/desktop generate:ui-catalog`
 * rewrites it; otherwise this test fails as soon as the two drift.
 */
const BUNDLED = fileURLToPath(
  new URL(
    "../../../../service/src/domain/agents/orchestration_skills/prompts/ui_catalog.md",
    import.meta.url,
  ),
);

describe("cadencr-ui catalog prompt", () => {
  it("matches the copy the service bundles", () => {
    const generated = cadencrUiCatalog.prompt();
    if (process.env.UPDATE_UI_CATALOG === "1") writeFileSync(BUNDLED, generated);
    expect(readFileSync(BUNDLED, "utf8")).toBe(generated);
  });

  it("documents every component and action", () => {
    const prompt = cadencrUiCatalog.prompt();
    for (const name of [...cadencrUiCatalog.componentNames, ...cadencrUiCatalog.actionNames]) {
      expect(prompt).toContain(`**${name}**`);
    }
    expect(prompt).toContain("```cadencr-ui");
  });
});
