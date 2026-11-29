import { describe, it, expect, beforeEach, vi } from "vitest";
import { AxiosError, AxiosHeaders } from "axios";
import { render, screen } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import FileSearchDialog from "./FileSearchDialog";
import type { FileMatchResult } from "@/api/generated";
import { retryUnlessSearchRootUnreadable } from "@/lib/api-errors";

const { mockFileSearch, mockOpenFile, mockOpenInNeovim } = vi.hoisted(() => ({
  mockFileSearch: vi.fn(),
  mockOpenFile: vi.fn(),
  mockOpenInNeovim: vi.fn(),
}));

vi.mock("@/api/generated", () => ({
  useFileSearch: mockFileSearch,
}));

vi.mock("@/hooks/useEditorState", () => ({
  useEditorState: () => ({ activePaneId: "main", openFile: mockOpenFile }),
}));

// `undefined` unless the pane is actually showing Neovim — the hook's own
// contract. Tests that care about the Neovim route override the return value.
vi.mock("./neovim/useOpenFileInNeovim", () => ({
  useOpenFileInNeovim: () => mockOpenInNeovim(),
}));

vi.mock("@/hooks/useSetting", () => ({
  useSetting: () => ({ value: "10" }),
}));

// Identity debounce so a typed query reaches the search params synchronously.
vi.mock("@/hooks/useDebouncedValue", () => ({
  useDebouncedValue: (value: unknown) => value,
}));

function file(path: string): FileMatchResult {
  return { path, positions: [], is_dir: false };
}

function mockResult(files: FileMatchResult[], gaps = { skipped: 0, invalidIgnoreRules: 0 }): void {
  mockFileSearch.mockReturnValue({
    data: { files, skipped_entries: gaps.skipped, invalid_ignore_rules: gaps.invalidIgnoreRules },
    isLoading: false,
  });
}

/** The service's answer when the project folder itself can't be listed. */
function rootUnreadable(): AxiosError {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError("Request failed with status code 409", "ERR_BAD_REQUEST", config, null, {
    data: {
      error: "Can't list files: the project folder no longer exists",
      code: "FILE_SEARCH_ROOT_UNREADABLE",
    },
    status: 409,
    statusText: "Conflict",
    headers: {},
    config,
  });
}

function renderDialog(): void {
  render(<FileSearchDialog projectId={1} featureId={1} open={true} onOpenChange={vi.fn()} />);
}

async function typeQuery(): Promise<void> {
  await userEvent.type(screen.getByPlaceholderText("Search files..."), "a");
}

describe("FileSearchDialog", () => {
  beforeEach(() => {
    mockFileSearch.mockReset();
    mockOpenFile.mockReset();
    mockOpenInNeovim.mockReset();
    // Default: no Neovim pane, so opens go to the CodeMirror tab store.
    mockOpenInNeovim.mockReturnValue(undefined);
  });

  it("opens the clicked file", async () => {
    mockResult([file("src/alpha.ts"), file("src/beta.ts")]);
    renderDialog();
    await typeQuery();

    await userEvent.click(screen.getByText("beta.ts"));

    expect(mockOpenFile).toHaveBeenCalledWith("main", "src/beta.ts", 10);
  });

  it("opens the highlighted file when Enter is pressed", async () => {
    mockResult([file("src/alpha.ts"), file("src/beta.ts")]);
    renderDialog();
    await typeQuery();

    await userEvent.keyboard("{Enter}");

    expect(mockOpenFile).toHaveBeenCalledWith("main", "src/alpha.ts", 10);
  });

  it("routes to Neovim instead of the tab store when the pane shows Neovim", async () => {
    // Neovim owns its own buffers, so adding a tab to the editor store would
    // open the file into a pane nobody is looking at.
    const openInNeovim = vi.fn();
    mockOpenInNeovim.mockReturnValue(openInNeovim);
    mockResult([file("src/alpha.ts")]);
    renderDialog();
    await typeQuery();

    await userEvent.keyboard("{Enter}");

    expect(openInNeovim).toHaveBeenCalledWith("src/alpha.ts");
    expect(mockOpenFile).not.toHaveBeenCalled();
  });

  it("shows a name holding a newline escaped and opens the real path", async () => {
    mockResult([file("src/a\nb.txt")]);
    renderDialog();
    await typeQuery();

    expect(screen.getByText('src/"a\\nb.txt"')).toBeInTheDocument();
    await userEvent.click(screen.getByText('"a\\nb.txt"'));

    expect(mockOpenFile).toHaveBeenCalledWith("main", "src/a\nb.txt", 10);
  });

  it("says how many items it couldn't read, above results that stay usable", async () => {
    mockResult([file("src/alpha.ts")], { skipped: 3, invalidIgnoreRules: 0 });
    renderDialog();
    await typeQuery();

    expect(screen.getByRole("status")).toHaveTextContent(
      "3 items couldn't be read, so results may be incomplete.",
    );
    await userEvent.keyboard("{Enter}");
    expect(mockOpenFile).toHaveBeenCalledWith("main", "src/alpha.ts", 10);
  });

  it("says an ignore rule couldn't be applied, on its own line", async () => {
    mockResult([file("src/alpha.ts")], { skipped: 2, invalidIgnoreRules: 1 });
    renderDialog();
    await typeQuery();

    const notes = screen.getAllByRole("status");
    expect(notes).toHaveLength(2);
    expect(notes[1]).toHaveTextContent(
      "1 invalid pattern in an ignore file was skipped, so some ignored files may appear.",
    );
  });

  it("shows no note when the search covered everything", async () => {
    mockResult([file("src/alpha.ts")]);
    renderDialog();
    await typeQuery();

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("says in the interface's words why the project folder can't be searched", async () => {
    mockFileSearch.mockReturnValue({ data: undefined, error: rootUnreadable(), isLoading: false });
    renderDialog();
    await typeQuery();

    expect(screen.getByRole("alert")).toHaveTextContent("The project folder can't be read");
    expect(screen.queryByText("No files found.")).not.toBeInTheDocument();
  });

  it("drops the rows a failed query kept from before, which point into that folder", async () => {
    mockFileSearch.mockReturnValue({
      data: { files: [file("src/old.ts")], skipped_entries: 0, invalid_ignore_rules: 0 },
      error: rootUnreadable(),
      isLoading: false,
    });
    renderDialog();
    await typeQuery();

    expect(screen.getByRole("alert")).toHaveTextContent("The project folder can't be read");
    expect(screen.queryByText("old.ts")).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(mockOpenFile).not.toHaveBeenCalled();
  });

  it("does not ask again for a folder it can't read", () => {
    mockResult([]);
    renderDialog();

    expect(mockFileSearch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({ retry: retryUnlessSearchRootUnreadable }),
      }),
    );
  });
});
