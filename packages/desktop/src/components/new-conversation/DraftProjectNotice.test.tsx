import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ComposerContextProvider,
  type ComposerContextValue,
} from "@/components/composer/ComposerContext";
import { serviceError } from "@/components/settings/custom-tabs/custom-tabs-fixtures";
import type { ProvisionalConversation } from "@/hooks/useProvisionalConversation";
import type { SlashCommand } from "@/lib/slash-command";
import { composerKeyFor, useComposerContextStore } from "@/stores/composer-context-store";
import { render, screen, waitFor } from "@/test-utils";
import { DraftProjectNotice, missingCommand, referencesOf } from "./DraftProjectNotice";

const mocks = vi.hoisted(() => ({ draft: "", resolve: vi.fn() }));
vi.mock("@/components/composer/ComposerContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/composer/ComposerContext")>()),
  useComposerDraftText: () => mocks.draft,
}));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListProjects: () => ({
    data: [
      { id: 1, name: "cadencr" },
      { id: 2, name: "site-client" },
    ],
  }),
  getResolveEditorPathQueryOptions: (params: { file_path: string }) => ({
    queryKey: ["resolve", params],
    queryFn: () => mocks.resolve(params),
  }),
}));

const KEY = composerKeyFor(5);
const COMMANDS = [{ name: "review", description: "", kind: "skill" } as SlashCommand];

function notice(hasMoved: boolean) {
  const conversation: ProvisionalConversation = {
    projectId: 2,
    isChanging: false,
    hasMoved,
    isPane: false,
    changeProject: vi.fn(),
  };
  const value = { featureId: 5, composerKey: KEY, slashCommands: COMMANDS };
  return (
    <ComposerContextProvider value={value as unknown as ComposerContextValue}>
      <DraftProjectNotice conversation={conversation} />
    </ComposerContextProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  useComposerContextStore.setState({ items: {} });
  mocks.resolve.mockImplementation(({ file_path }: { file_path: string }) =>
    file_path === "src/host.rs"
      ? Promise.reject(serviceError(404, "NOT_FOUND", "no such file"))
      : Promise.resolve({}),
  );
});

describe("DraftProjectNotice", () => {
  it("names the files the new project does not have, and only those", async () => {
    mocks.draft = "Compare @src/host.rs with @README.md";
    render(notice(true));
    expect(await screen.findByText("@src/host.rs not found in site-client")).toBeInTheDocument();
    expect(screen.queryByText(/README/)).not.toBeInTheDocument();
  });

  it("checks nothing while the project is the one the draft was written in", async () => {
    mocks.draft = "Read @src/host.rs";
    render(notice(false));
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it("does not look for what a pasted snippet names", async () => {
    mocks.draft = 'Fix this:\n```ts\nimport x from "@src/host.rs";\n```\nin @README.md';
    render(notice(true));
    await waitFor(() => expect(mocks.resolve).toHaveBeenCalled());
    expect(mocks.resolve).not.toHaveBeenCalledWith(
      expect.objectContaining({ file_path: "src/host.rs" }),
    );
  });

  it("says where an excerpt kept from the previous project comes from", () => {
    mocks.draft = "";
    useComposerContextStore.getState().add(KEY, {
      kind: "terminal",
      label: "Terminal 1",
      content: "error",
    });
    useComposerContextStore.getState().bindToProject(KEY, 1);
    render(notice(true));
    expect(screen.getByText("“Terminal 1” comes from cadencr")).toBeInTheDocument();
  });
});

describe("missingCommand", () => {
  const missing = (draft: string, commands: SlashCommand[] | undefined = COMMANDS) =>
    missingCommand(referencesOf(draft), commands);

  it("names a leading command the project's own list lacks", () => {
    expect(missing("/deploy now")).toBe("/deploy");
    expect(missing("/review now")).toBeNull();
    expect(missing("/clear")).toBeNull();
    expect(missing("run /deploy")).toBeNull();
  });

  it.each(["/etc/hosts", "/tmp is full, clean it"])("takes %s for a path", (draft) => {
    expect(missing(draft)).toBeNull();
  });

  it("says nothing before that list is known", () => {
    expect(missing("/deploy", [])).toBeNull();
    expect(missingCommand(referencesOf("/deploy"), undefined)).toBeNull();
  });
});
