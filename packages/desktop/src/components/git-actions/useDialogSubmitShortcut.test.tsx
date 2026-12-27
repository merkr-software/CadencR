import { useState, type ReactElement } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  createWorkspaceActivity,
  WorkspaceActivityProvider,
} from "@/components/workspace-pool/workspace-activity";
import { DialogSubmitHint } from "@/components/KbdShortcut";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { beginShortcutRecording } from "@/lib/shortcuts/recording";
import { useDialogSubmitShortcut } from "./useDialogSubmitShortcut";

interface ProbeProps {
  open?: boolean;
  enabled?: boolean;
  hint?: boolean;
  onSubmit: () => void;
}

function Probe({ open = true, enabled, hint = true, onSubmit }: ProbeProps): ReactElement {
  useDialogSubmitShortcut({ open, enabled, onSubmit });
  return (
    <Dialog open={open}>
      <DialogContent>
        <DialogTitle>Probe</DialogTitle>
        {hint && <DialogSubmitHint />}
      </DialogContent>
    </Dialog>
  );
}

/** Returns false when the press was prevented, as `dispatchEvent` does. */
function press(init: KeyboardEventInit = { metaKey: true }): boolean {
  return fireEvent.keyDown(document.body, { key: "Enter", code: "Enter", ...init });
}

describe("useDialogSubmitShortcut", () => {
  it("submits an open dialog on ⌘+Enter and Ctrl+Enter only", () => {
    const onSubmit = vi.fn();
    const { rerender } = render(<Probe onSubmit={onSubmit} />);

    press({});
    expect(onSubmit).not.toHaveBeenCalled();
    press({ metaKey: true });
    press({ ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);

    rerender(<Probe open={false} onSubmit={onSubmit} />);
    press();
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("submits once while the keys are held", () => {
    const onSubmit = vi.fn();
    render(<Probe onSubmit={onSubmit} />);

    press();
    press({ metaKey: true, repeat: true });

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("answers for the dialog in front only, even when it cannot submit", () => {
    const behind = vi.fn();
    const front = vi.fn();
    const tree = (frontOpen: boolean, enabled: boolean): ReactElement => (
      <>
        <Probe onSubmit={behind} />
        <Probe open={frontOpen} enabled={enabled} onSubmit={front} />
      </>
    );
    const { rerender } = render(tree(false, true));
    rerender(tree(true, true));

    press();
    expect(front).toHaveBeenCalledTimes(1);

    rerender(tree(true, false));
    expect(press()).toBe(false);
    expect(front).toHaveBeenCalledTimes(1);
    expect(behind).not.toHaveBeenCalled();

    rerender(tree(false, true));
    press();
    expect(behind).toHaveBeenCalledTimes(1);
  });

  it("leaves the dialog alone when one that has no such chord is in front", () => {
    const behind = vi.fn();
    const tree = (frontOpen: boolean): ReactElement => (
      <>
        <Probe onSubmit={behind} />
        <Dialog open={frontOpen}>
          <DialogContent>
            <DialogTitle>Command palette</DialogTitle>
          </DialogContent>
        </Dialog>
      </>
    );
    const { rerender } = render(tree(false));
    rerender(tree(true));

    press();
    expect(behind).not.toHaveBeenCalled();

    rerender(tree(false));
    press();
    expect(behind).toHaveBeenCalledTimes(1);
  });

  it("does nothing in a dialog that does not show the chord", () => {
    const onSubmit = vi.fn();
    render(<Probe hint={false} onSubmit={onSubmit} />);

    press();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("does not submit the dialog behind when the front one closes on submit", () => {
    const behind = vi.fn();
    function Nested(): ReactElement {
      const [open, setOpen] = useState(false);
      return (
        <>
          <Probe onSubmit={behind} />
          <Probe open={open} onSubmit={() => act(() => setOpen(false))} />
          <button onClick={() => setOpen(true)}>open</button>
        </>
      );
    }
    const { getByText } = render(<Nested />);
    fireEvent.click(getByText("open"));

    press();
    expect(behind).not.toHaveBeenCalled();
    press();
    expect(behind).toHaveBeenCalledTimes(1);
  });

  it("answers for a dialog opened from a hidden conversation, which is on screen", () => {
    const onSubmit = vi.fn();
    render(
      <WorkspaceActivityProvider value={createWorkspaceActivity(false)}>
        <Probe onSubmit={onSubmit} />
      </WorkspaceActivityProvider>,
    );

    press();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("stands down while a shortcut is recorded", () => {
    const onSubmit = vi.fn();
    render(<Probe onSubmit={onSubmit} />);

    const endRecording = beginShortcutRecording();
    expect(press()).toBe(true);
    endRecording();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
