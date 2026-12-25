import { describe, expect, it } from "vitest";
import {
  bundleFixture,
  installedListing,
  projectFixture,
  tabFixture,
} from "./custom-tabs-fixtures";
import { installedEntries, localEntries } from "./plugin-entries";

const summary = (entries: ReturnType<typeof localEntries>) =>
  entries.map(({ type, key }) => [type, key]);

describe("localEntries", () => {
  it("gives a plugin its own tabs, and a card to what stands alone, by name", () => {
    const entries = localEntries({
      tabs: [
        tabFixture({ id: "notes", name: "Notes" }),
        tabFixture({ id: "aurora-tab", name: "Tab", bundle_id: "aurora" }),
        tabFixture({ id: "graph", name: "Graph", managed: true }),
      ],
      bundles: [bundleFixture()],
      themes: [],
      projects: [
        { ...projectFixture(7, "Provider: My agent"), authoring_target: "provider" },
        projectFixture(8, "app"),
      ],
    });
    expect(summary(entries)).toEqual([
      ["local", "local:aurora"],
      ["provider", "provider:7"],
      ["tab", "tab:notes"],
    ]);
    expect(entries[0]).toMatchObject({ tabs: [{ id: "aurora-tab" }] });
    // The project's name says what it is; the card already does.
    expect(entries[1]?.name).toBe("My agent");
  });

  it("keeps a part whose plugin is not listed", () => {
    const tab = tabFixture({ id: "aurora-tab", bundle_id: "aurora" });
    const entries = localEntries({ tabs: [tab], bundles: [], themes: [], projects: [] });
    expect(summary(entries)).toEqual([["tab", "tab:aurora-tab"]]);
  });
});

describe("installedEntries", () => {
  const nova = { id: "nova", name: "Nova" };
  const tab = tabFixture({ id: "nova-tab", name: "Nova tab", managed: true });

  it("groups the installed parts of a plugin, its tab first", () => {
    const entries = installedEntries(
      [tab],
      [
        installedListing("plugin", "nova"),
        installedListing("theme", "nova-theme", { partOf: nova }),
        installedListing("tab", "nova-tab", { partOf: nova }),
        installedListing("lsp", "nova-lsp", { partOf: nova, installed: undefined }),
      ],
    );
    expect(summary(entries)).toEqual([["installed", "plugin:nova"]]);
    expect(entries[0]).toMatchObject({
      parts: [
        { kind: "tab", tab: { id: "nova-tab" } },
        { kind: "theme", tab: undefined },
      ],
    });
  });

  it("lists an installed tab without its catalog", () => {
    expect(summary(installedEntries([tab], []))).toEqual([["tab", "tab:nova-tab"]]);
  });

  it("leaves out a language server Cadencr only found on this computer", () => {
    const found = { version: null, active: true, usable: true, restartRequired: false };
    const entries = installedEntries(
      [],
      [
        installedListing("lsp", "gopls", { installed: { ...found, managed: false } }),
        installedListing("lsp", "ruff", { installed: { ...found, managed: true } }),
      ],
    );
    expect(summary(entries)).toEqual([["single", "lsp:ruff"]]);
  });
});
