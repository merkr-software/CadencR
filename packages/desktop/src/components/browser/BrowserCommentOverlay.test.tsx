import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { render, screen } from "@/test-utils";
import type { BrowserElementContext } from "@/lib/desktop-bridge";
import type { BrowserElementSource } from "@/shared/browser-source";
import { BrowserCommentOverlay } from "./BrowserCommentOverlay";

const openSource = vi.hoisted(() => vi.fn());
vi.mock("./useOpenElementSource", () => ({ useOpenElementSource: () => openSource }));

const element = { path: "src/components/Button.tsx", line: 6, column: 5 };
const usage = { path: "src/App.tsx", line: 15, column: 7 };
const shared: BrowserElementSource = { framework: "react", element, usage, primary: "usage" };

function show(context: Partial<BrowserElementContext>, initialText = "") {
  const onCancel = vi.fn();
  const props = {
    scopeId: 1,
    containerRef: { current: document.body as HTMLDivElement },
    onSave: vi.fn(),
    onCancel,
    onToggleScreenshot: vi.fn(),
    onRemove: vi.fn(),
  };
  const draft = (extra: Partial<BrowserElementContext>) => ({
    id: "a",
    initialText,
    box: null,
    includeScreenshot: true,
    editing: false,
    number: 1,
    context: {
      tabId: "tab-1",
      url: "http://localhost:5173",
      title: "App",
      capturedAt: "",
      screenshotPngBase64: "",
      element: {
        selectorCandidates: [],
        tagName: "button",
        attributes: {},
        boundingBox: { x: 0, y: 0, width: 1, height: 1 },
        computedStyles: {},
      },
      diagnostics: { consoleErrors: [], failedNetworkRequests: [] },
      ...extra,
    },
  });
  const view = render(<BrowserCommentOverlay {...props} draft={draft(context)} />);
  return {
    onCancel,
    update: (next: Partial<BrowserElementContext>) =>
      view.rerender(<BrowserCommentOverlay {...props} draft={draft(next)} />),
  };
}
const field = () => screen.getByPlaceholderText("Add a comment...");

describe("BrowserCommentOverlay", () => {
  beforeEach(() => openSource.mockClear());

  it("looks as before for an element without a source", () => {
    show({});
    expect(screen.queryByRole("button", { name: /Open/ })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/Defined in/)).toBeNull();
  });

  it("opens the place it is used, or the one it is defined, and gives the page back", async () => {
    const { onCancel } = show({ source: shared });
    expect(screen.getByTitle("src/App.tsx:15")).toHaveTextContent("src/App.tsx:15");
    await userEvent.click(screen.getByRole("button", { name: /Open/ }));
    expect(openSource).toHaveBeenLastCalledWith(usage);
    expect(onCancel).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("button", { name: "Defined in Button.tsx:6" }));
    expect(openSource).toHaveBeenLastCalledWith(element);
  });

  it("keeps a comment being written, on opening the file and on Escape", async () => {
    const { onCancel } = show({ source: shared });
    await userEvent.type(field(), "Make it bigger");
    await userEvent.click(screen.getByRole("button", { name: /Open/ }));
    await userEvent.type(field(), "{Escape}");
    expect(openSource).toHaveBeenCalledOnce();
    expect(onCancel).not.toHaveBeenCalled();
    expect(field()).toHaveValue("Make it bigger");
  });

  it("closes an untouched form on Escape", async () => {
    const { onCancel } = show({}, "Saved text");
    await userEvent.type(field(), "{Escape}");
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("shows the search while it lasts, and a file without inventing its line", () => {
    const { update } = show({ sourcePending: true });
    expect(screen.getByRole("status")).toHaveTextContent("Looking for its file…");
    const place = { path: "src/App.vue", line: null, column: null };
    update({ source: { framework: "vue", element: place, primary: "element" } });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTitle("src/App.vue")).toHaveTextContent(/^src\/App\.vue$/);
  });
});
