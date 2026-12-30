// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorStore } from "@/stores/editor-store";
import { rejectApiRequests } from "@/test/reject-api-requests";
import EditorSubTabs from "./EditorSubTabs";

// Reveal in Finder reads /api/editor/root on mount, even without a menu click.
vi.mock("@/hooks/useFileTreeMutations", () => ({ useFileTreeMutations: () => ({}) }));

const FEATURE = 41;
const PANE = "main";

describe("EditorSubTabs names", () => {
  beforeEach(rejectApiRequests);
  beforeEach(() => {
    act(() => {
      useEditorStore.setState({ features: {} });
      useEditorStore.getState().initFeature(FEATURE);
      useEditorStore.getState().openFile(FEATURE, PANE, "dir/a\nb.txt");
    });
  });

  it("shows a name holding a newline escaped the way git prints it", () => {
    render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    expect(screen.getByText('"a\\nb.txt"')).toBeInTheDocument();
    expect(screen.getByRole("button", { name: 'Close "a\\nb.txt"' })).toBeInTheDocument();
  });

  it("escapes a disambiguated folder/name the same way", () => {
    act(() => useEditorStore.getState().openFile(FEATURE, PANE, "other/a\nb.txt"));
    render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    expect(screen.getByText('dir/"a\\nb.txt"')).toBeInTheDocument();
    expect(screen.getByText('other/"a\\nb.txt"')).toBeInTheDocument();
  });

  it("identifies which of two identically named files is closing", () => {
    const store = useEditorStore.getState();
    store.openFile(FEATURE, PANE, "one/file.ts");
    store.setDirty(FEATURE, PANE, "one/file.ts", true);
    store.openFile(FEATURE, PANE, "two/file.ts");
    render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    fireEvent.click(screen.getByLabelText("Close one/file.ts"));
    expect(screen.getByRole("dialog")).toHaveTextContent("one/file.ts");
  });

  // Hover swaps the dot for the cross. A pressed icon that leaves the DOM before
  // the mouse is released makes Chromium drop the click: both stay in it.
  it("keeps the close icons out of the way of the pointer", () => {
    act(() => useEditorStore.getState().setDirty(FEATURE, PANE, "dir/a\nb.txt", true));
    render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    const close = screen.getByRole("button", { name: 'Close "a\\nb.txt"' });
    const icons = [...close.children];
    expect(icons).toHaveLength(2);
    for (const icon of icons) expect(icon).toHaveClass("pointer-events-none");
    fireEvent.mouseEnter(close);
    expect([...close.children]).toEqual(icons);
  });

  it("picks a file and closes it from the keyboard", () => {
    const store = useEditorStore.getState();
    act(() => store.openFile(FEATURE, PANE, "two.ts"));
    render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    const [first, second] = screen.getAllByRole("tab");
    expect(second).toHaveAttribute("aria-selected", "true");
    second!.focus();
    fireEvent.keyDown(second!, { key: "ArrowLeft" });
    expect(first).toHaveFocus();
    expect(second).toHaveAttribute("aria-selected", "true");
    fireEvent.click(first!);
    expect(first).toHaveAttribute("aria-selected", "true");
    first!.focus();
    fireEvent.keyDown(first!, { key: "Delete" });
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByRole("tab")).toHaveFocus();
  });

  it("forgets a close from the keyboard that was cancelled", async () => {
    const store = useEditorStore.getState();
    act(() => {
      store.openFile(FEATURE, PANE, "two.ts");
      store.setDirty(FEATURE, PANE, "two.ts", true);
    });
    const { user } = render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    const dirty = screen.getByRole("tab", { name: "two.ts" });
    dirty.focus();
    fireEvent.keyDown(dirty, { key: "Delete" });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    (document.activeElement as HTMLElement).blur();
    act(() => store.closeTab(FEATURE, PANE, ["dir/a\nb.txt"]));
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByRole("tab")).not.toHaveFocus();
  });

  it("follows the file on screen when the one shown is closed", () => {
    const store = useEditorStore.getState();
    act(() => store.openFile(FEATURE, PANE, "two.ts"));
    act(() => store.openFile(FEATURE, PANE, "three.ts"));
    render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    fireEvent.click(screen.getByRole("tab", { name: "two.ts" }));
    screen.getByRole("tab", { name: "two.ts" }).focus();
    fireEvent.keyDown(screen.getByRole("tab", { name: "two.ts" }), { key: "Delete" });
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { selected: true })).toHaveFocus();
  });

  it("closes one file per press, and leaves combinations to the shortcuts", () => {
    const store = useEditorStore.getState();
    act(() => store.openFile(FEATURE, PANE, "two.ts"));
    render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    const last = screen.getByRole("tab", { selected: true });
    last.focus();
    fireEvent.keyDown(last, { key: "ArrowLeft", metaKey: true, altKey: true });
    fireEvent.keyDown(last, { key: "Backspace", metaKey: true });
    fireEvent.keyDown(last, { key: "Backspace", repeat: true });
    expect(last).toHaveFocus();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    // What the delete key of a Mac sends.
    fireEvent.keyDown(last, { key: "Backspace" });
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("lists every open file in a menu once there are several", async () => {
    act(() => useEditorStore.getState().openFile(FEATURE, PANE, "two.ts"));
    const { user } = render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    await user.click(screen.getByRole("button", { name: "Open files" }));
    await user.click(screen.getByRole("menuitem", { name: '"a\\nb.txt"' }));
    expect(screen.getByRole("tab", { name: '"a\\nb.txt"' })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("shows a row without files only when it holds the tree's toggle", () => {
    act(() => useEditorStore.setState({ features: {} }));
    const { rerender } = render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    expect(screen.queryByRole("tablist")).toBeNull();
    rerender(
      <EditorSubTabs
        featureId={FEATURE}
        paneId={PANE}
        projectId={1}
        leading={<button type="button">Tree</button>}
      />,
    );
    expect(screen.getByRole("button", { name: "Tree" })).toBeInTheDocument();
  });

  it("names the escaped file in the unsaved-changes dialog", () => {
    act(() => useEditorStore.getState().setDirty(FEATURE, PANE, "dir/a\nb.txt", true));
    render(<EditorSubTabs featureId={FEATURE} paneId={PANE} projectId={1} />);
    fireEvent.click(screen.getByRole("button", { name: 'Close "a\\nb.txt"' }));
    expect(screen.getByRole("dialog")).toHaveTextContent('unsaved changes in "a\\nb.txt"');
  });
});
