import { AxiosError, AxiosHeaders } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@/test-utils";
import {
  OpenDiffInEditorProvider,
  useOpenDiffInEditor,
} from "@/components/diff/OpenDiffInEditorContext";
import { EditorPreviewSurface } from "./EditorPreviewSurface";

const resolveEditorPathMock = vi.hoisted(() => vi.fn());

vi.mock("@/api/generated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/generated")>();
  return {
    ...actual,
    resolveEditorPath: resolveEditorPathMock,
  };
});

vi.mock("@/components/Markdown", () => ({
  Markdown: ({ content }: { content: string }) => {
    const open = useOpenDiffInEditor();
    return (
      <div data-testid="markdown-preview">
        {content}
        {open && (
          <>
            <button type="button" onClick={() => open("src/App.tsx", 12)}>
              open-bare
            </button>
            <button type="button" onClick={() => open("./sibling.md")}>
              open-explicit
            </button>
          </>
        )}
      </div>
    );
  },
}));

function notFoundError(): AxiosError {
  const headers = new AxiosHeaders();
  return new AxiosError("Not Found", "ERR_BAD_REQUEST", undefined, undefined, {
    status: 404,
    statusText: "Not Found",
    headers,
    config: { headers },
    data: {},
  });
}

function getSrcDoc(): string {
  const iframe = screen.getByTitle("SVG preview");
  expect(iframe).toBeInstanceOf(HTMLIFrameElement);
  return iframe.getAttribute("srcdoc") ?? "";
}

describe("EditorPreviewSurface", () => {
  it("enables rich copy for Markdown previews", () => {
    const { container } = render(
      <EditorPreviewSurface
        kind="markdown"
        content="# Preview"
        filePath="preview.md"
        projectId={1}
        featureId={1}
      />,
    );

    expect(screen.getByTestId("markdown-preview")).toHaveTextContent("# Preview");
    expect(container.querySelector("[data-rich-copy='true']")).toBeInTheDocument();
  });

  it("renders SVG content inside a sandboxed iframe", () => {
    const content = '<svg onload="window.parent.evil = true"><circle cx="4" cy="4" r="4" /></svg>';

    const { container } = render(
      <EditorPreviewSurface
        kind="svg"
        content={content}
        filePath="preview.svg"
        projectId={1}
        featureId={1}
      />,
    );

    const iframe = screen.getByTitle("SVG preview");

    expect(iframe).toBeInstanceOf(HTMLIFrameElement);
    expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    expect(iframe).toHaveAttribute("srcdoc", expect.stringContaining(content));
    expect(container.querySelector("svg")).toBeNull();
  });

  it("bridges mod-w from the sandboxed HTML preview to the editor close shortcut", () => {
    render(
      <EditorPreviewSurface
        kind="html"
        content="<h1>Preview</h1>"
        filePath="preview.html"
        projectId={1}
        featureId={1}
      />,
    );

    const iframe = screen.getByTitle("HTML preview");
    const srcDoc = iframe.getAttribute("srcdoc") ?? "";

    expect(srcDoc).toContain("cadencr-preview-shortcut");
    expect(srcDoc).toContain("editor-close");
    expect(srcDoc).toContain("keydown");
  });

  it("bridges mod-w from the sandboxed SVG preview to the editor close shortcut", () => {
    render(
      <EditorPreviewSurface
        kind="svg"
        content="<svg />"
        filePath="preview.svg"
        projectId={1}
        featureId={1}
      />,
    );

    const srcDoc = getSrcDoc();

    expect(srcDoc).toContain("cadencr-preview-shortcut");
    expect(srcDoc).toContain("editor-close");
    expect(srcDoc).toContain("keydown");
  });

  it("adds cursor-anchored wheel zoom support to the sandboxed SVG preview", () => {
    render(
      <EditorPreviewSurface
        kind="svg"
        content="<svg />"
        filePath="preview.svg"
        projectId={1}
        featureId={1}
      />,
    );

    const srcDoc = getSrcDoc();

    expect(srcDoc).toContain('addEventListener("wheel"');
    expect(srcDoc).toContain("Math.exp(-event.deltaY");
    expect(srcDoc).toContain('transformOrigin = "0 0"');
  });
});

it("does not dispatch arbitrary host shortcuts from a forged preview message", () => {
  render(
    <EditorPreviewSurface
      kind="html"
      content="<h1>Preview</h1>"
      filePath="preview.html"
      projectId={1}
      featureId={1}
    />,
  );
  const frame = screen.getByTitle<HTMLIFrameElement>("HTML preview");
  const onKey = vi.fn();
  window.addEventListener("keydown", onKey);
  const message = {
    type: "cadencr-preview-shortcut",
    shortcut: "editor-close",
    key: "k",
    code: "KeyK",
    metaKey: true,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  };
  window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data: message }));
  expect(onKey).not.toHaveBeenCalled();
  window.dispatchEvent(
    new MessageEvent("message", {
      source: frame.contentWindow,
      data: { ...message, key: "w", code: "KeyZ" },
    }),
  );
  expect(onKey).toHaveBeenCalledOnce();
  expect(onKey.mock.calls[0][0]).toMatchObject({
    key: "w",
    code: "KeyW",
    metaKey: true,
    shiftKey: false,
    altKey: false,
  });
  window.removeEventListener("keydown", onKey);
});

describe("Markdown preview link resolution", () => {
  beforeEach(() => {
    resolveEditorPathMock.mockReset();
  });

  it("opens the file-relative path first when it exists (GitHub-style nested README link)", async () => {
    const onOpen = vi.fn();
    resolveEditorPathMock.mockResolvedValueOnce({
      resolved_path: "/repo/packages/desktop/src/App.tsx",
      is_dir: false,
      origin: "workspace",
      readonly: false,
      remapped: false,
    });

    render(
      <OpenDiffInEditorProvider onOpenFileInEditor={onOpen}>
        <EditorPreviewSurface
          kind="markdown"
          content="# Desktop README"
          filePath="packages/desktop/README.md"
          projectId={1}
          featureId={2}
        />
      </OpenDiffInEditorProvider>,
    );

    fireEvent.click(screen.getByText("open-bare"));
    await waitFor(() => {
      expect(onOpen).toHaveBeenCalledWith("packages/desktop/src/App.tsx", 12, undefined);
    });
    expect(resolveEditorPathMock).toHaveBeenCalledWith(
      { project_id: 1, feature_id: 2, file_path: "packages/desktop/src/App.tsx" },
      expect.any(AbortSignal),
    );
  });

  it("falls back to repo-relative when the file-relative candidate returns 404", async () => {
    const onOpen = vi.fn();
    resolveEditorPathMock.mockRejectedValueOnce(notFoundError());

    render(
      <OpenDiffInEditorProvider onOpenFileInEditor={onOpen}>
        <EditorPreviewSurface
          kind="markdown"
          content="# Nested Guide"
          filePath="docs/guides/setup.md"
          projectId={1}
          featureId={2}
        />
      </OpenDiffInEditorProvider>,
    );

    fireEvent.click(screen.getByText("open-bare"));
    await waitFor(() => {
      expect(onOpen).toHaveBeenCalledWith("src/App.tsx", 12, undefined);
    });
    expect(resolveEditorPathMock).toHaveBeenCalledWith(
      { project_id: 1, feature_id: 2, file_path: "docs/guides/src/App.tsx" },
      expect.any(AbortSignal),
    );
  });

  it("opens explicit ./ links synchronously without probing", () => {
    const onOpen = vi.fn();

    render(
      <OpenDiffInEditorProvider onOpenFileInEditor={onOpen}>
        <EditorPreviewSurface
          kind="markdown"
          content="# Nested Guide"
          filePath="docs/guides/setup.md"
          projectId={1}
          featureId={2}
        />
      </OpenDiffInEditorProvider>,
    );

    fireEvent.click(screen.getByText("open-explicit"));
    expect(onOpen).toHaveBeenCalledWith("docs/guides/sibling.md", undefined, undefined);
    expect(resolveEditorPathMock).not.toHaveBeenCalled();
  });
});
