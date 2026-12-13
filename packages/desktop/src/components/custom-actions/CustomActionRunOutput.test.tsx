import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { CustomActionRun } from "@/api/generated";
import { CustomActionRunOutput } from "./CustomActionRunOutput";

function run(stdout: string, stderr: string): CustomActionRun {
  return {
    id: 1,
    action_id: 1,
    feature_id: 1,
    started_at: "2026-12-13 10:00:00",
    ended_at: "2026-12-13 10:00:01",
    exit_code: 1,
    triggered_by: "manual",
    stdout,
    stderr,
  };
}

describe("CustomActionRunOutput", () => {
  it("shows stderr after stdout without carrying a color left open in stdout", () => {
    render(<CustomActionRunOutput run={run("\x1b[32mok\n", "\n\nboom")} />);

    const log = screen.getByRole("log");
    expect(log.textContent).toBe("ok\nboom");
    const ok = screen.getByText("ok");
    expect(ok.tagName).toBe("SPAN");
    expect(ok.style.color).not.toBe("");
    // "boom" is a bare text node of the <pre>, not inside the green span.
    expect(screen.getByText(/boom/).tagName).toBe("PRE");
  });

  it("shows either stream alone", () => {
    const { rerender } = render(<CustomActionRunOutput run={run("", "only stderr")} />);
    expect(screen.getByRole("log").textContent).toBe("only stderr");

    rerender(<CustomActionRunOutput run={run("only stdout\n", "")} />);
    expect(screen.getByRole("log").textContent).toBe("only stdout");
  });
});
