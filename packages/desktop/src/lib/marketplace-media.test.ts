import { describe, expect, it } from "vitest";
import { buildListings } from "./marketplace-listings";
import { signedMixedCatalogSchema } from "./marketplace-catalog";
import { auroraTheme, signedCatalog } from "./marketplace-plugin-fixtures";
import { catalogMedia, mediaKey, versionMedia } from "./marketplace-media";
import type { ManagedThemeCatalogResponse } from "@/api/generated";

const image = (slot: string, width = 1600, height = 1000) => ({
  url: `https://github.com/acme/aurora/releases/download/v1.0.0/${slot}.png`,
  sha256: slot.length % 2 ? "b".repeat(64) : "c".repeat(64),
  size: 2048,
  media_type: "image/png",
  width,
  height,
});

function media(version: string, extra: Record<string, unknown> = {}) {
  return {
    kind: "media",
    package: {
      media: {
        target: { kind: "theme", id: "aurora-theme", version },
        icon: image("media-icon", 512, 512),
        gallery: [{ ...image("media-gallery-1"), caption: "The editor" }, image("media-gallery-2")],
        ...extra,
      },
    },
  };
}

describe("catalogMedia", () => {
  it("reads an entry's media only right after that entry", () => {
    const found = catalogMedia([[auroraTheme("1.0.0"), media("1.0.0")]]);
    const entry = found.get(mediaKey("theme", "aurora-theme", "1.0.0"));
    expect(entry?.icon?.slot).toBe("icon");
    expect(entry?.gallery.map((item) => [item.slot, item.caption])).toEqual([
      ["gallery-1", "The editor"],
      ["gallery-2", undefined],
    ]);
    expect(catalogMedia([[media("1.0.0"), auroraTheme("1.0.0")]]).size).toBe(0);
    expect(catalogMedia([[auroraTheme("1.0.0"), media("2.0.0")]]).size).toBe(0);
  });

  it("drops what it cannot use without renumbering the rest", () => {
    const unusable = media("1.0.0", {
      icon: { ...image("media-icon", 512, 512), media_type: "image/avif" },
      gallery: [{ ...image("media-gallery-1"), sha256: "nope" }, image("media-gallery-2")],
      video: [{ url: "future" }],
    });
    const entry = catalogMedia([[auroraTheme("1.0.0"), unusable]]).get(
      mediaKey("theme", "aurora-theme", "1.0.0"),
    );
    expect(entry?.icon).toBeUndefined();
    expect(entry?.gallery.map((item) => item.slot)).toEqual(["gallery-2"]);
  });

  it("finds media in a catalog that was already parsed", () => {
    const parsed = signedMixedCatalogSchema.parse(
      signedCatalog([auroraTheme("1.0.0"), media("1.0.0")]),
    );
    const entry = catalogMedia([parsed.signed.packages]).get(
      mediaKey("theme", "aurora-theme", "1.0.0"),
    );
    expect(entry?.gallery).toHaveLength(2);
  });

  it("keeps the first catalog's copy of an entry", () => {
    const later = media("1.0.0", { gallery: [image("media-gallery-1")] });
    const found = catalogMedia([
      [auroraTheme("1.0.0"), media("1.0.0")],
      [auroraTheme("1.0.0"), later],
    ]);
    expect(found.get(mediaKey("theme", "aurora-theme", "1.0.0"))?.gallery).toHaveLength(2);
  });
});

describe("listing media", () => {
  function catalog(packages: unknown[]): ManagedThemeCatalogResponse {
    return {
      index: {
        signed: {
          schema_version: 2,
          generated_at: "2026-11-28T00:00:00Z",
          expires_at: "2026-12-05T00:00:00Z",
          packages,
        },
        signature: { algorithm: "ed25519", key_id: "test", value: "" },
      },
      recommended_versions: { "aurora-theme": "2.0.0" },
      verified: true,
      error: null,
    };
  }

  it("attaches each version's signed media and falls back to the newest with media", () => {
    const listings = buildListings({
      themeCatalog: catalog([auroraTheme("1.0.0"), media("1.0.0"), auroraTheme("2.0.0")]),
    });
    const theme = listings.find((listing) => listing.key === "theme:aurora-theme");
    expect(theme?.versions.find((entry) => entry.version === "1.0.0")?.media?.icon).toBeDefined();
    expect(theme?.versions.find((entry) => entry.version === "2.0.0")?.media).toBeUndefined();
    expect(versionMedia(theme?.versions ?? [], "2.0.0")?.target.version).toBe("1.0.0");
    expect(versionMedia(theme?.versions ?? [], "1.0.0")?.target.version).toBe("1.0.0");
  });

  it("never lends a revoked version's media to another version", () => {
    const signed = catalogMedia([[auroraTheme("1.0.0"), media("1.0.0")]]).get(
      mediaKey("theme", "aurora-theme", "1.0.0"),
    );
    const versions = [
      { version: "2.0.0", minApp: "0.15.0", platforms: [] },
      { version: "1.0.0", minApp: "0.15.0", platforms: [], media: signed, blocked: "revoked" },
    ];
    expect(versionMedia(versions, "2.0.0")).toBeUndefined();
    expect(versionMedia(versions, "1.0.0")).toBe(signed);
  });

  it("leaves listings of a catalog without media untouched", () => {
    const sources = { themeCatalog: catalog([auroraTheme("1.0.0")]) };
    const theme = buildListings(sources).find((listing) => listing.key === "theme:aurora-theme");
    expect(theme?.versions.every((entry) => entry.media === undefined)).toBe(true);
  });
});
