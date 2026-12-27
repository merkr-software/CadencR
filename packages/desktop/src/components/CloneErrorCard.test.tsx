import { describe, expect, it, vi } from "vitest";
import type { CloneError } from "@/api/generated";
import { render, screen } from "@/test-utils";
import { CloneErrorCard } from "./CloneErrorCard";

function error(overrides: Partial<CloneError>): CloneError {
  return {
    code: "unknown",
    detail: null,
    message: "failed",
    hint: "",
    raw_output: "fatal: could not read from remote repository",
    git_command: "git clone git://host/app.git",
    ...overrides,
  } as CloneError;
}

describe("CloneErrorCard", () => {
  it("calls git's own output Git output", () => {
    render(<CloneErrorCard error={error({})} host="host" onRetry={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Git output" })).toBeInTheDocument();
  });

  it("gives the details a neutral label when no git command printed them", () => {
    render(
      <CloneErrorCard
        error={error({ git_command: "", raw_output: "The machine refused: 409" })}
        host="host"
        text={{ title: "Could not start there", hint: "" }}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Details" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Git output" })).toBeNull();
  });
});
