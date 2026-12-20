import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { translateUi } from "@/lib/i18n/ui";
import { MachineScope } from "@/lib/mesh/machine-scope";
import type { PromptReference } from "../prompt-syntax";
import { dressPromptReference, PromptInlineText, setPromptReferenceProject } from ".";

const { getFeature } = vi.hoisted(() => ({ getFeature: vi.fn() }));
vi.mock(import("@/api/generated"), async (importOriginal) => ({
  ...(await importOriginal()),
  getFeature,
}));
vi.mock("@/hooks/useProjectColor", () => ({ useProjectColor: () => "8b5cf6" }));
vi.mock("@/hooks/useProjectIcon", () => ({ useProjectIconUrl: () => null }));

function show(element: ReactElement): HTMLElement {
  const client = new QueryClient();
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>).container;
}

const PROMPT =
  "/cadencr:review @src/a/index.ts\nand @src/b/index.ts in @src/ui/ like [@@qa / Fix it](cadencr-conversation:feature/7).";

beforeEach(() => {
  getFeature.mockReset();
  getFeature.mockResolvedValue({ project_id: 3 });
});

describe("PromptInlineText", () => {
  it("shows references by their short names and keeps every other character", () => {
    const container = show(<PromptInlineText text={PROMPT} />);
    expect(container.textContent).toBe("review a/index.ts\nand b/index.ts in ui/ like Fix it.");
    expect(screen.getAllByRole("img").map((token) => token.getAttribute("title"))).toEqual([
      "/cadencr:review",
      "src/a/index.ts",
      "src/b/index.ts",
      "src/ui/",
      "qa / Fix it",
    ]);
  });

  it("names each reference in full to assistive technology", () => {
    show(<PromptInlineText text={PROMPT} />);
    expect(screen.getByRole("img", { name: "Command /cadencr:review" })).toBeVisible();
    expect(screen.getByRole("img", { name: "File src/b/index.ts" })).toHaveTextContent(
      "b/index.ts",
    );
    expect(screen.getByRole("img", { name: "Folder src/ui/" })).toBeVisible();
    expect(screen.getByRole("img", { name: "Conversation qa / Fix it" })).toBeVisible();
  });

  it("adds no element around a prompt without references", () => {
    const container = show(<PromptInlineText text={"**plain** <b>\n  text"} />);
    expect(container.innerHTML).toBe("**plain** &lt;b&gt;\n  text");
  });

  it("asks the caller which commands exist, and shows other projects", () => {
    const container = show(
      <PromptInlineText
        text="run /ping and /pong with [@@qa / Fix](cadencr-conversation:feature/7)"
        isCommand={(name) => name === "ping"}
        currentProject="web"
      />,
    );
    expect(container.textContent).toBe("run ping and /pong with qa / Fix");
  });

  it("paints a conversation with its project's color once that is known", async () => {
    show(<PromptInlineText text={PROMPT} />);
    await vi.waitFor(() =>
      expect(
        screen.getByTitle("qa / Fix it").style.getPropertyValue("--prompt-reference-color"),
      ).toBe("#8b5cf6"),
    );
    expect(getFeature).toHaveBeenCalledExactlyOnceWith(7, expect.anything());
  });

  it("never looks another machine's conversation up on this one", () => {
    show(
      <MachineScope nodeId="peer" featureId={1}>
        <PromptInlineText text={PROMPT} />
      </MachineScope>,
    );
    expect(screen.getByTitle("qa / Fix it")).toBeVisible();
    expect(getFeature).not.toHaveBeenCalled();
  });
});

describe("dressPromptReference", () => {
  const references: PromptReference[] = [
    { kind: "file", path: "src/a.tsx", isDir: false },
    { kind: "file", path: "src/ui/", isDir: true },
    { kind: "command", name: "ping", trigger: "$" },
    { kind: "command", name: "cadencr:review", trigger: "/" },
    { kind: "conversation", featureId: 7, label: "qa / Fix" },
  ];

  it.each(references)("gives a Lexical element what React renders: %j", (reference) => {
    const element = document.createElement("span");
    dressPromptReference(element, reference, translateUi);
    show(
      <MachineScope nodeId="peer" featureId={1}>
        <PromptInlineText
          text={
            reference.kind === "conversation"
              ? "[@@qa / Fix](cadencr-conversation:feature/7)"
              : reference.kind === "file"
                ? `@${reference.path}`
                : `${reference.trigger}${reference.name}`
          }
          isCommand={() => true}
        />
      </MachineScope>,
    );
    const rendered = screen.getByRole("img");
    const attributes = (from: Element) =>
      Object.fromEntries(
        Array.from(from.attributes, ({ name, value }) => [name, value]).filter(
          ([name]) => name !== "spellcheck",
        ),
      );
    expect(attributes(element)).toEqual(attributes(rendered));
  });

  it("swaps a conversation's dot for its project's logo, and back", () => {
    const element = document.createElement("span");
    dressPromptReference(element, references[4], translateUi);
    setPromptReferenceProject(element, { color: "8b5cf6", iconUrl: "blob:logo" });
    expect(element).toHaveAttribute("data-project-logo");
    expect(element.style.getPropertyValue("--prompt-reference-image")).toBe('url("blob:logo")');
    setPromptReferenceProject(element, { color: "8b5cf6", iconUrl: null });
    expect(element).not.toHaveAttribute("data-project-logo");
    expect(element.style.getPropertyValue("--prompt-reference-image")).toBe("");
    expect(element.style.getPropertyValue("--prompt-reference-color")).toBe("#8b5cf6");
    setPromptReferenceProject(element, null);
    expect(element.style.getPropertyValue("--prompt-reference-color")).toBe("");
  });
});
