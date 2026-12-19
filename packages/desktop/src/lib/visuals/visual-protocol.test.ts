import { describe, expect, it } from "vitest";
import { parseVisualFrameMessage } from "./visual-protocol";

describe("parseVisualFrameMessage", () => {
  it("accepts the shell's and the bridge's messages", () => {
    expect(parseVisualFrameMessage({ type: "cadencr-visual:port-ready" })).toEqual({
      type: "cadencr-visual:port-ready",
    });
    expect(parseVisualFrameMessage({ type: "cadencr-visual:size", height: 240 })).toEqual({
      type: "cadencr-visual:size",
      height: 240,
    });
    expect(
      parseVisualFrameMessage({
        type: "cadencr-visual:error",
        message: "boom",
      }),
    ).toEqual({
      type: "cadencr-visual:error",
      message: "boom",
    });
    expect(parseVisualFrameMessage({ type: "cadencr-visual:escape" })).toEqual({
      type: "cadencr-visual:escape",
    });
    expect(
      parseVisualFrameMessage({
        type: "cadencr-visual:action",
        name: "openFile",
        params: { path: "src/a.ts" },
      }),
    ).toEqual({ type: "cadencr-visual:action", name: "openFile", params: { path: "src/a.ts" } });
  });

  it("rejects anything else posted to the window", () => {
    for (const data of [
      null,
      "cadencr-visual:port-ready",
      { type: "cadencr-visual:ready" },
      { type: "cadencr-visual:size", height: -1 },
      { type: "cadencr-visual:size", height: Number.POSITIVE_INFINITY },
      { type: "cadencr-visual:render", html: "<p>" },
      { type: "cadencr-visual:error", message: "x".repeat(5000) },
      { type: "cadencr-visual:action", name: "sendToTerminal", params: { command: "ls" } },
      // A visual's buttons are its own drawing: it cannot answer the agent.
      { type: "cadencr-visual:action", name: "submit", params: { values: { go: true } } },
    ]) {
      expect(parseVisualFrameMessage(data)).toBeNull();
    }
  });
});
