import { describe, expect, it } from "vitest";
import { render, screen } from "@/test-utils";
import { CodeBlockShell } from "./CodeBlockShell";

describe("CodeBlockShell", () => {
  it("wraps its content in a card under a language header", () => {
    render(
      <CodeBlockShell language="tsx" code="const a = 1;">
        <pre>const a = 1;</pre>
      </CodeBlockShell>,
    );

    expect(screen.getByText("tsx")).toBeInTheDocument();
    expect(screen.getByText("const a = 1;")).toBeInTheDocument();
  });
});
