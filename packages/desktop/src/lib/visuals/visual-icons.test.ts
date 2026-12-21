import { describe, expect, it } from "vitest";
import { VISUAL_ICON_TABLE } from "./visual-icon-data";
import {
  VISUAL_ICON_NAMES,
  lucideIconShapes,
  pickIcons,
  referencedIcons,
  type VisualIconTable,
} from "./visual-icons";

const CHECK = [["path", { d: "M20 6 9 17l-5-5" }]] as const;

describe("referencedIcons", () => {
  it("finds icons named in each documented form", () => {
    const html = `<i data-icon="git-branch"></i><i data-icon='tag'></i><i data-icon=bug></i>
      <script>cadencr.icon('database'); window.cadencr.icon( "rocket" );
      cadencr.diagram("#d", { nodes: [{ id: "a", icon: "server" }, { "icon": 'globe' }] });</script>`;
    expect(referencedIcons(html)).toEqual([
      "git-branch",
      "tag",
      "bug",
      "database",
      "rocket",
      "server",
      "globe",
    ]);
  });

  it("ignores icon names used as ordinary words", () => {
    const html = `<p>Click x to close. Info: the code splits in a circle.</p>
      <script>const x = 1; const info = { code: 2 }; split(list);</script>`;
    expect(referencedIcons(html)).toEqual([]);
  });

  it("keeps names outside the list, and only what is written as a name", () => {
    const html = `<i data-icon="layout"></i><i data-icon="unicorn"></i><i data-icon="Rocket"></i>
      <i data-icon="\${item.icon}"></i><i data-icon=""></i><i data-icon-drawn="check"></i>`;
    expect(referencedIcons(html)).toEqual(["layout", "unicorn"]);
  });
});

describe("pickIcons", () => {
  it("keeps only the named icons the table has", () => {
    const table: VisualIconTable = { check: CHECK, x: CHECK, database: CHECK };
    expect(pickIcons(["check", "user", "constructor"], table)).toEqual({ check: CHECK });
  });
});

describe("lucideIconShapes", () => {
  it("reads the shapes of a Lucide icon module and drops React keys", () => {
    const module = {
      __iconData: {
        name: "check",
        node: [["path", { d: "M20 6", key: "abc", "stroke-width": 2 }]],
      },
    };
    expect(lucideIconShapes(module)).toEqual([["path", { d: "M20 6", "stroke-width": "2" }]]);
  });

  it("rejects modules of another form", () => {
    expect(lucideIconShapes({ default: {} })).toBeNull();
    expect(lucideIconShapes({ __iconData: { node: [["path"]] } })).toBeNull();
    expect(lucideIconShapes({ __iconData: { node: [] } })).toBeNull();
  });
});

describe("visual icon table", () => {
  it("has the shapes of every listed icon", () => {
    expect(Object.keys(VISUAL_ICON_TABLE).sort()).toEqual([...VISUAL_ICON_NAMES].sort());
    for (const shapes of Object.values(VISUAL_ICON_TABLE)) {
      expect(shapes?.length).toBeGreaterThan(0);
    }
  });
});
