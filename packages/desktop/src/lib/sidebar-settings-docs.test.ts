import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CHOICE_ROWS, ROW_ELEMENTS, SWITCH_ROWS } from "@/components/sidebar-display-rows";
import { sectionOrderDescription } from "@/components/SidebarSectionOrder";
import { SIDEBAR_OPTIONS } from "./sidebar-config";
import { SIDEBAR_PRESETS, sidebarPresetValues } from "./sidebar-presets";
import { THEME_IDS } from "./themes/types";

/**
 * The settings catalog agents read through MCP describes the sidebar with the
 * texts of its display options. The service cannot import them, so its copy
 * is checked here: change both together.
 */
const DOCS_PATH = "packages/mcp/src/control/settings_docs/sidebar.json";
const GENERAL_DOCS_PATH = "packages/mcp/src/control/settings_docs/general.json";
const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8"));
const docs = z
  .object({
    preset_keeps: z.array(z.string()),
    presets: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        description: z.string(),
        overrides: z.record(z.string(), z.string()),
      }),
    ),
    keys: z.record(
      z.string(),
      z.object({
        label: z.string().optional(),
        description: z.string(),
        values: z.record(z.string(), z.string()).optional(),
      }),
    ),
  })
  .parse(readJson(DOCS_PATH));

describe(DOCS_PATH, () => {
  it.each([...SWITCH_ROWS, ...ROW_ELEMENTS])("describes $id as the interface does", (row) => {
    expect(docs.keys[SIDEBAR_OPTIONS[row.id].key]).toMatchObject({
      label: row.label,
      description: row.description,
    });
  });

  it.each([...CHOICE_ROWS])("describes $id and its values as the interface does", (row) => {
    const titles = row.options.flatMap(({ value, title }) => (title ? [[value, title]] : []));
    const doc = docs.keys[SIDEBAR_OPTIONS[row.id].key];
    expect(doc).toMatchObject({ label: row.label, description: row.description });
    expect(doc?.values ?? {}).toEqual(Object.fromEntries(titles));
  });

  it("describes the block order as the interface does", () => {
    expect(docs.keys[SIDEBAR_OPTIONS.sectionOrder.key]?.description).toBe(
      sectionOrderDescription(),
    );
  });

  it("offers the presets of the interface", () => {
    expect(docs.presets.map(({ id, label, description }) => ({ id, label, description }))).toEqual(
      SIDEBAR_PRESETS.map(({ id, label, description }) => ({ id, label, description })),
    );
  });

  it.each([...SIDEBAR_PRESETS])("applies $id as the interface does", ({ id }) => {
    const applied = sidebarPresetValues(id);
    const overrides = Object.entries(applied).filter(([, value]) => value !== null);
    expect(docs.presets.find((preset) => preset.id === id)?.overrides).toEqual(
      Object.fromEntries(overrides),
    );
    const kept = Object.values(SIDEBAR_OPTIONS)
      .map((option) => option.key)
      .filter((key) => !(key in applied));
    expect([...docs.preset_keeps].sort()).toEqual(kept.sort());
  });
});

describe(GENERAL_DOCS_PATH, () => {
  it("lists the built-in themes", () => {
    const { appearance } = z
      .object({ appearance: z.object({ theme_current: z.object({ description: z.string() }) }) })
      .parse(readJson(GENERAL_DOCS_PATH));
    const list = /^The active theme: ([^;]+);/.exec(appearance.theme_current.description)?.[1];
    expect(list?.replace(" (when unset)", "").split(", ")).toEqual([...THEME_IDS]);
  });
});
