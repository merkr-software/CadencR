import { afterEach, describe, expect, it } from "vitest";
import { AxiosError } from "axios";
import { ThemeChassis, ThemeTabs } from "@/api/generated";
import { translateUi, uiI18n } from "@/lib/i18n/ui";
import { marketplaceError } from "./marketplace";
import {
  managedThemeEntrySchema,
  managedThemeInventoryError,
  managedThemeDataSchema,
  duplicateThemeResponseSchema,
  parseManagedThemeResponse,
} from "./theme-marketplace";
import { DRACULA_THEME } from "./themes/dracula";
import { TERMINAL_DARK_THEME, TERMINAL_LIGHT_THEME } from "./themes/cadencr-terminal";

const theme = {
  id: "managed:midnight",
  path: "/themes/midnight/theme.json",
  content: "{}",
  assets: {},
  issues: [],
  theme: { label: "Midnight", appearance: "dark", cssVars: {}, xterm: DRACULA_THEME.xterm },
};
const entry = {
  id: "midnight",
  name: "Midnight",
  version: "1.0.0",
  sha256: "a".repeat(64),
  active: false,
  theme,
};

describe("managed theme response boundaries", () => {
  it("allows all independent chassis and tab combinations supported by the service", () => {
    for (const chassis of Object.values(ThemeChassis)) {
      for (const tabs of Object.values(ThemeTabs)) {
        const document = { ...theme.theme, chrome: { chassis, tabs } };
        const parsed = managedThemeEntrySchema.parse({
          ...entry,
          theme: { ...theme, theme: document },
        });
        expect(parsed.theme?.theme?.chrome).toEqual({ chassis, tabs });
      }
    }
  });

  it.each([TERMINAL_DARK_THEME, TERMINAL_LIGHT_THEME])(
    "accepts $id chrome and a custom caret color and rejects unknown chrome",
    ({ label, appearance, xterm, chrome }) => {
      const cssVars = {
        ...DRACULA_THEME.cssVars,
        "--prompt-marker": "#2db47d",
        "--tab-block-bg": "#2db47d",
        "--tab-block-fg": "#08090b",
      };
      const document = { label, appearance, cssVars, xterm, chrome };
      const managed = { ...entry, theme: { ...theme, theme: document } };
      expect(managedThemeEntrySchema.parse(managed).theme?.theme).toEqual(document);
      for (const key of ["tabs", "chassis"]) {
        const invalid = { ...document, chrome: { ...chrome, [key]: "unknown" } };
        expect(
          managedThemeEntrySchema.safeParse({ ...entry, theme: { ...theme, theme: invalid } })
            .success,
        ).toBe(false);
      }
    },
  );

  it("preserves optional offline policy warnings at managed boundaries", () => {
    const warning = "Remote policy unavailable; cached policy used.";
    expect(managedThemeEntrySchema.parse({ ...entry, warning }).warning).toBe(warning);
    expect(
      duplicateThemeResponseSchema.parse({
        theme: { ...theme, id: "copy" },
        workspace: {
          project_id: 1,
          feature_id: 2,
          cwd: "/copy",
          file: "theme.json",
          created: true,
        },
        warning,
      }).warning,
    ).toBe(warning);
    expect(managedThemeEntrySchema.safeParse({ ...entry, warning: 3 }).success).toBe(false);
  });

  it("preserves a diagnostic row without accepting an empty digest for a valid theme", () => {
    expect(
      managedThemeEntrySchema.safeParse({
        ...entry,
        theme: null,
        sha256: "",
        error: "Missing revision",
        error_code: "THEME_NOT_FOUND",
      }).success,
    ).toBe(true);
    expect(managedThemeEntrySchema.safeParse({ ...entry, sha256: "" }).success).toBe(false);
    expect(managedThemeEntrySchema.safeParse({ ...entry, theme: null }).success).toBe(false);
  });
  it("requires the full terminal palette before rendering a valid theme", () => {
    expect(managedThemeEntrySchema.safeParse(entry).success).toBe(true);
    expect(
      managedThemeEntrySchema.safeParse({
        ...entry,
        theme: { ...theme, theme: { ...theme.theme, xterm: {} } },
      }).success,
    ).toBe(false);
  });
  it("validates the author document and full workspace in duplication responses", () => {
    expect(
      duplicateThemeResponseSchema.safeParse({
        theme: { ...theme, id: "midnight-copy" },
        workspace: {
          project_id: 1,
          feature_id: 2,
          cwd: "/themes/copy",
          file: "theme.json",
          created: true,
        },
      }).success,
    ).toBe(true);
    expect(
      duplicateThemeResponseSchema.safeParse({
        theme: { id: "copy", path: "/copy" },
        workspace: { project_id: 1 },
      }).success,
    ).toBe(false);
  });
});

describe("theme label Rust parity", () => {
  const parse = (label: string) =>
    managedThemeEntrySchema.safeParse({
      ...entry,
      theme: { ...theme, theme: { ...theme.theme, label } },
    });
  it.each(["😀".repeat(64), "  Midnight  ", "\u0085Midnight\u0085", "\uFEFF"])(
    "accepts scalar-counted labels without altering signed fields: %s",
    (label) => {
      const result = parse(label);
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.theme?.theme?.label).toBe(label);
    },
  );
  it.each(["", " \t\n", "\u0085", "\u2000\u3000", "😀".repeat(65), "a".repeat(65), "\ud800"])(
    "rejects invalid or overlong labels: %s",
    (label) => {
      expect(parse(label).success).toBe(false);
    },
  );
  it("checks trimmed bounds rather than padded document length", () => {
    expect(parse(" ".repeat(100) + "a".repeat(64) + " ".repeat(100)).success).toBe(true);
    expect(parse(" ".repeat(100) + "a".repeat(65)).success).toBe(false);
  });
});

describe("managed theme texture", () => {
  const halo = { color: "#fff", size: 64, x: 18, y: 32, blur: 64, opacity: 0.5 };
  const themeWithTexture = (texture: unknown) => ({
    ...theme,
    theme: { ...theme.theme, chrome: { texture } },
  });
  const withTexture = (texture: unknown) => ({ ...entry, theme: themeWithTexture(texture) });
  const inventoryTexture = (texture: unknown) =>
    managedThemeEntrySchema.parse(withTexture(texture)).theme?.theme.chrome?.texture;
  /** The same texture read back through each response that carries a document. */
  const boundaries: [string, (texture: unknown) => unknown][] = [
    ["an inventory entry", inventoryTexture],
    [
      "a verified preview",
      (texture) => managedThemeDataSchema.parse(themeWithTexture(texture)).theme.chrome?.texture,
    ],
    [
      "a duplicate response",
      (texture) =>
        duplicateThemeResponseSchema.parse({
          theme: { ...themeWithTexture(texture), id: "midnight-copy" },
          workspace: {
            project_id: 1,
            feature_id: 2,
            cwd: "/copy",
            file: "theme.json",
            created: true,
          },
        }).theme.theme.chrome?.texture,
    ],
  ];

  it.each(["still", "circular", "lava", "glow"])(
    "preserves %s motion for the texture",
    (motion) => {
      const texture = { halos: [halo, halo], motion, drift: 8, intensity: 2 };
      expect(inventoryTexture(texture)).toEqual(texture);
    },
  );

  it("accepts a null motion as no shared animation mode", () => {
    const texture = { halos: [halo], motion: null };
    expect(inventoryTexture(texture)).toEqual(texture);
  });

  /**
   * `intensity` is serialized even for a theme written before it existed, and
   * the generated motion type is nullable. A path that rejected either would
   * report a failure for a theme the service already stored.
   */
  it.each(boundaries)(
    "accepts a legacy texture carrying the backend's defaults on %s",
    (_, read) => {
      const texture = {
        base: null,
        halos: [halo],
        image: null,
        grain: null,
        veil: false,
        intensity: 1,
      };
      expect(read(texture)).toEqual(texture);
    },
  );

  it.each(boundaries)("keeps an explicit motion and intensity on %s", (_, read) => {
    const texture = { halos: [halo], motion: "circular", drift: 12, intensity: 2 };
    expect(read(texture)).toEqual(texture);
  });

  it.each([0, 600])("preserves a shared drift of %s seconds", (drift) => {
    const texture = { halos: [halo], drift };
    expect(inventoryTexture(texture)).toEqual(texture);
  });

  it("accepts null drift as an unspecified duration", () => {
    const texture = { halos: [{ ...halo, drift: null }], drift: null };
    expect(inventoryTexture(texture)).toEqual(texture);
  });

  it("preserves legacy per-halo drift when the texture omits it", () => {
    const texture = { halos: [{ ...halo, drift: 8 }, halo] };
    expect(inventoryTexture(texture)).toEqual(texture);
  });

  it.each([
    { motion: "bounce" },
    { intensity: -0.1 },
    { intensity: 2.1 },
    { drift: -0.1 },
    { drift: 600.1 },
    { drift: "8" },
    { halos: [{ ...halo, drift: 600.1 }] },
    { halos: [{ ...halo, motion: "glow" }] },
  ])("rejects a texture with invalid halo settings: %j", (texture) => {
    expect(managedThemeEntrySchema.safeParse(withTexture(texture)).success).toBe(false);
  });
});

afterEach(async () => {
  await uiI18n.changeLanguage("en");
  uiI18n.removeResourceBundle("fr", "ui");
});

it("keeps managed-theme validation errors translatable after a language change", async () => {
  let failure: unknown;
  try {
    parseManagedThemeResponse(managedThemeEntrySchema, { ...entry, sha256: "", id: "" });
  } catch (error: unknown) {
    failure = error;
  }

  const before = marketplaceError(failure);
  expect(before).toContain("Validated theme requires its revision digest");
  expect(before).toContain("expected string to have >=1 characters");

  uiI18n.addResourceBundle("fr", "ui", {
    appearance: { library: { managedDigestRequired: "Empreinte de la révision requise" } },
  });
  await uiI18n.changeLanguage("fr");

  const after = marketplaceError(failure);
  expect(after).toContain("Empreinte de la révision requise");
  expect(after).toContain("expected string to have >=1 characters");
});

it("reports managed theme list failures using transport details or the list fallback", async () => {
  const error = new AxiosError("Network Error", "ERR_NETWORK");
  expect(managedThemeInventoryError(error, translateUi)).toBe("Network Error");

  uiI18n.addResourceBundle("fr", "ui", {
    appearance: { library: { loadManagedFailed: "Impossible de charger les thèmes installés" } },
  });
  await uiI18n.changeLanguage("fr");

  expect(managedThemeInventoryError({ code: "ETIMEDOUT" }, translateUi)).toBe(
    "Impossible de charger les thèmes installés",
  );
});
