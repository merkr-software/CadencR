import { afterEach, expect, it, vi } from "vitest";

import { fireEvent, render, screen } from "@/test-utils";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { BranchConfirmDialog } from "./BranchConfirmDialog";

const initial = useWsSessionStore.getState();
afterEach(() => useWsSessionStore.setState(initial, true));

it("does not discard changes on the chord the user sends a prompt with", () => {
  const resolveBranchConfirm = vi.fn();
  useWsSessionStore.setState({
    branchConfirm: { sessionId: "7", messageId: 1, kind: "rewind", reason: "2 files changed." },
    resolveBranchConfirm,
  });
  render(<BranchConfirmDialog wsSessionId="7" />);
  const discard = screen.getByRole("button", { name: "Discard & rewind" });
  expect(discard.querySelector("[data-kbd-hint]")).toBeNull();

  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Enter", metaKey: true });
  expect(resolveBranchConfirm).not.toHaveBeenCalled();

  fireEvent.click(discard);
  expect(resolveBranchConfirm).toHaveBeenCalledWith(true);
});
