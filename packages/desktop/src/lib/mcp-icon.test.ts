import { describe, expect, it } from "vitest";
import type { McpIcon } from "@/api/generated";
import { pickMcpIcon } from "./mcp-icon";

const any: McpIcon = { src: "https://acme.com/any.svg", theme: null };
const light: McpIcon = { src: "https://acme.com/light.svg", theme: "light" };
const dark: McpIcon = { src: "https://acme.com/dark.svg", theme: "dark" };

describe("pickMcpIcon", () => {
  it("prefers the theme's own icon, then a neutral one, then whatever exists", () => {
    expect(pickMcpIcon([any, light, dark], "dark")).toBe(dark);
    expect(pickMcpIcon([light, any], "dark")).toBe(any);
    expect(pickMcpIcon([light], "dark")).toBe(light);
    expect(pickMcpIcon([], "dark")).toBeUndefined();
  });
});
