import { describe, expect, it } from "vitest";
import { isSelfMachine, rowMachineBadge, type RowMachine } from "@/lib/row-machine";

const remote: RowMachine = { id: "r", name: "build-box", isSelf: false, online: true };
const offline: RowMachine = { ...remote, online: false };
const self: RowMachine = { id: "s", name: "laptop", isSelf: true, online: true };

describe("isSelfMachine", () => {
  it("counts a row without a machine as this machine", () => {
    expect(isSelfMachine(undefined)).toBe(true);
    expect(isSelfMachine(self)).toBe(true);
    expect(isSelfMachine(remote)).toBe(false);
  });
});

describe("rowMachineBadge", () => {
  it("auto names only another machine", () => {
    expect(rowMachineBadge("auto", undefined, "This machine")).toBeNull();
    expect(rowMachineBadge("auto", self, "laptop")).toBeNull();
    expect(rowMachineBadge("auto", remote, "laptop")).toEqual({
      style: "name",
      name: "build-box",
      isSelf: false,
      online: true,
    });
  });

  it("name names every machine, this one by its own name", () => {
    expect(rowMachineBadge("name", undefined, "laptop")).toEqual({
      style: "name",
      name: "laptop",
      isSelf: true,
      online: true,
    });
    expect(rowMachineBadge("name", self, "fallback")?.name).toBe("laptop");
    expect(rowMachineBadge("name", remote, "laptop")?.name).toBe("build-box");
  });

  it("icon shows the glyph for every machine and keeps the name for its tooltip", () => {
    expect(rowMachineBadge("icon", undefined, "laptop")).toMatchObject({
      style: "icon",
      name: "laptop",
    });
    expect(rowMachineBadge("icon", offline, "laptop")).toEqual({
      style: "icon",
      name: "build-box",
      isSelf: false,
      online: false,
    });
  });

  it("leaves this machine unnamed until its name is known", () => {
    expect(rowMachineBadge("name", undefined, undefined)).toMatchObject({
      name: null,
      isSelf: true,
    });
    expect(rowMachineBadge("name", remote, undefined)?.name).toBe("build-box");
  });

  it("auto leaves the name to a machine group's header; name and icon keep it", () => {
    expect(rowMachineBadge("auto", remote, "laptop", true)).toBeNull();
    expect(rowMachineBadge("auto", remote, "laptop", false)?.name).toBe("build-box");
    expect(rowMachineBadge("name", remote, "laptop", true)?.name).toBe("build-box");
    expect(rowMachineBadge("icon", offline, "laptop", true)).toMatchObject({
      style: "icon",
      name: "build-box",
      online: false,
    });
    expect(rowMachineBadge("name", undefined, "laptop", true)?.name).toBe("laptop");
    expect(rowMachineBadge("hidden", remote, "laptop", true)).toBeNull();
  });

  it("hidden never shows it", () => {
    expect(rowMachineBadge("hidden", remote, "laptop")).toBeNull();
    expect(rowMachineBadge("hidden", undefined, "laptop")).toBeNull();
  });
});
