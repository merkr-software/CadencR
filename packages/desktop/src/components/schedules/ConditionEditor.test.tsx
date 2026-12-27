import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { toConditionDraft } from "@/lib/schedules/condition";
import { ConditionEditor } from "./ConditionEditor";

describe("ConditionEditor", () => {
  // A command runs on this machine: the service refuses one on a schedule
  // that runs elsewhere (`SCHEDULE_NODE_CONDITION`).
  it("cannot be turned on for runs on another machine, and says why", () => {
    render(
      <ConditionEditor
        value={toConditionDraft(null)}
        onChange={vi.fn()}
        targetsExistingConversation={false}
        runsElsewhere
      />,
    );
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.getByText(/can't wait on one\. Choose This machine/)).toBeInTheDocument();
  });

  it("flags a condition left on when the runs moved elsewhere, and lets it be turned off", async () => {
    const onChange = vi.fn();
    const value = { enabled: true, command: "pnpm test", timeoutSeconds: 120 };
    const { user } = render(
      <ConditionEditor
        value={value}
        onChange={onChange}
        targetsExistingConversation={false}
        runsElsewhere
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/Turn the condition off/);
    await user.click(screen.getByRole("switch"));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...value, enabled: false });
  });

  it("stays available for runs on this machine", () => {
    render(
      <ConditionEditor
        value={toConditionDraft(null)}
        onChange={vi.fn()}
        targetsExistingConversation={false}
      />,
    );
    expect(screen.getByRole("switch")).toBeEnabled();
  });
});
