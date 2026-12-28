import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import {
  useListFeatureResources,
  type FeatureResources,
  type ProcessResources,
} from "@/api/generated";
import { navigateToConversation } from "@/lib/conversation-route";
import { ProcessesSection } from "./ProcessesSection";

const { navigate, phone } = vi.hoisted(() => ({ navigate: vi.fn(), phone: { current: false } }));

vi.mock("@/api/generated", () => ({ useListFeatureResources: vi.fn() }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => phone.current }));
vi.mock("@/lib/conversation-route", () => ({ navigateToConversation: vi.fn() }));
vi.mock("@/components/ProjectBadge", () => ({
  ProjectBadge: ({ projectId }: { projectId: number }) => <i data-project={projectId} />,
}));
vi.mock("@/components/CadencrLogo", () => ({ CadencrLogo: () => <i data-logo="cadencr" /> }));
vi.mock("@/lib/provider-icons", () => ({
  ProviderIcon: ({ providerId }: { providerId: string }) => <i data-logo={providerId} />,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

const MB = 1024 ** 2;

function process(
  pid: number,
  name: string,
  cpu: number,
  megabytes: number,
  source: ProcessResources["source"] = "agent_child",
): ProcessResources {
  return { pid, name, source, cpu_percent: cpu, memory_bytes: megabytes * MB };
}

const LOGIN: FeatureResources = {
  feature_id: 5,
  title: "Login",
  project_id: 1,
  project_name: "web",
  runtime_provider: "claude_code",
  processes: [process(11, "claude", 3, 400, "agent"), process(12, "rustc", 95, 120)],
};
const DOCS: FeatureResources = {
  feature_id: 6,
  title: "Docs",
  project_id: 2,
  project_name: "site",
  runtime_provider: null,
  processes: [process(13, "node vite.js", 20, 900, "detached")],
};

function answer(result: { data?: FeatureResources[]; error?: Error }): void {
  vi.mocked(useListFeatureResources).mockReturnValue({
    data: result.data,
    error: result.error ?? null,
    isError: result.error !== undefined,
  } as ReturnType<typeof useListFeatureResources>);
}

function rowTexts(): (string | null)[][] {
  return screen
    .getAllByRole("row")
    .map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent));
}

describe("ProcessesSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    phone.current = false;
  });

  it("groups the processes under their conversation's total, the busiest first", () => {
    answer({ data: [DOCS, LOGIN] });
    render(<ProcessesSection />);

    expect(screen.getByRole("radio", { name: "By conversation" })).toBeChecked();
    expect(rowTexts()).toEqual([
      ["Process", "PID", "CPU", "Memory"],
      ["Total3 processes", "118%", "1.4 GB"],
      ["Login · web2 processes", "98%", "520 MB"],
      ["rustc", "12", "95%", "120 MB"],
      ["claude", "11", "3%", "400 MB"],
      ["Docs · site1 process", "20%", "900 MB"],
      ["node vite.js detached", "13", "20%", "900 MB"],
    ]);
    expect(screen.getByRole("columnheader", { name: "CPU" })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
  });

  it("sorts the conversations and their processes from a column header", async () => {
    answer({ data: [LOGIN, DOCS] });
    const { user } = render(<ProcessesSection />);
    await user.click(screen.getByRole("button", { name: "Memory" }));

    expect(rowTexts().map((cells) => cells[0])).toEqual([
      "Process",
      "Total3 processes",
      "Docs · site1 process",
      "node vite.js detached",
      "Login · web2 processes",
      "claude",
      "rustc",
    ]);
    expect(screen.getByRole("columnheader", { name: "Memory" })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    expect(screen.getByRole("columnheader", { name: "CPU" })).not.toHaveAttribute("aria-sort");
  });

  it("folds a conversation to its total, and keeps it folded through the flat list", async () => {
    answer({ data: [LOGIN, DOCS] });
    const { user } = render(<ProcessesSection />);
    await user.click(screen.getByRole("button", { name: "Collapse Login" }));

    const folded = [
      "Process",
      "Total3 processes",
      "Login · web2 processes",
      "Docs · site1 process",
      "node vite.js detached",
    ];
    expect(rowTexts().map((cells) => cells[0])).toEqual(folded);

    await user.click(screen.getByRole("radio", { name: "Flat list" }));
    expect(screen.getByText("rustc")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "By conversation" }));
    expect(rowTexts().map((cells) => cells[0])).toEqual(folded);

    await user.click(screen.getByRole("button", { name: "Expand Login" }));
    expect(screen.getByText("rustc")).toBeInTheDocument();
  });

  it("folds and unfolds every conversation at once", async () => {
    answer({ data: [LOGIN, DOCS] });
    const { user } = render(<ProcessesSection />);
    await user.click(screen.getByRole("button", { name: "Collapse Login" }));
    await user.click(screen.getByRole("button", { name: "Collapse all conversations" }));
    expect(rowTexts()).toEqual([
      ["Process", "PID", "CPU", "Memory"],
      ["Total3 processes", "118%", "1.4 GB"],
      ["Login · web2 processes", "98%", "520 MB"],
      ["Docs · site1 process", "20%", "900 MB"],
    ]);

    await user.click(screen.getByRole("button", { name: "Expand Docs" }));
    await user.click(screen.getByRole("button", { name: "Expand all conversations" }));
    expect(rowTexts()).toHaveLength(7);

    await user.click(screen.getByRole("radio", { name: "Flat list" }));
    expect(screen.queryByRole("button", { name: /all conversations$/ })).not.toBeInTheDocument();
  });

  it("filters by project or process, with the totals of what is left", async () => {
    answer({ data: [LOGIN, DOCS] });
    const { user } = render(<ProcessesSection />);
    const filter = screen.getByRole("textbox", { name: "Filter projects and processes" });
    await user.type(filter, "rust");
    expect(rowTexts()).toEqual([
      ["Process", "PID", "CPU", "Memory"],
      ["Total1 process", "95%", "120 MB"],
      ["Login · web1 process", "95%", "120 MB"],
      ["rustc", "12", "95%", "120 MB"],
    ]);

    await user.clear(filter);
    await user.type(filter, "site");
    expect(rowTexts().map((cells) => cells[0])).toEqual([
      "Process",
      "Total1 process",
      "Docs · site1 process",
      "node vite.js detached",
    ]);

    await user.clear(filter);
    await user.type(filter, "nope");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Nothing running matches “nope”.");

    await user.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(filter).toHaveFocus();
    expect(rowTexts()).toHaveLength(7);
  });

  it("opens every match of a filter, then folds back what was folded before", async () => {
    answer({ data: [LOGIN, DOCS] });
    const { user } = render(<ProcessesSection />);
    const filter = screen.getByRole("textbox", { name: "Filter projects and processes" });
    await user.click(screen.getByRole("button", { name: "Collapse Login" }));
    await user.type(filter, "rustc");
    expect(screen.getByText("rustc")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Collapse all conversations" }));
    expect(screen.queryByText("rustc")).not.toBeInTheDocument();

    await user.clear(filter);
    expect(screen.queryByText("rustc")).not.toBeInTheDocument();
    expect(screen.getByText("node vite.js")).toBeInTheDocument();

    await user.type(filter, "rustc");
    expect(screen.getByText("rustc")).toBeInTheDocument();
  });

  it("clears the filter with Escape, which leaves Settings only without one", async () => {
    answer({ data: [LOGIN] });
    const leave = vi.fn();
    document.addEventListener("keydown", leave);
    const { user } = render(<ProcessesSection />);
    const filter = screen.getByRole("textbox", { name: "Filter projects and processes" });
    await user.type(filter, "x");
    leave.mockClear();
    await user.keyboard("{Escape}");
    expect(filter).toHaveValue("");
    expect(leave).not.toHaveBeenCalled();

    await user.type(filter, "x");
    await user.click(screen.getByRole("radio", { name: "Flat list" }));
    leave.mockClear();
    await user.keyboard("{Escape}");
    expect(filter).toHaveValue("");
    expect(leave).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(leave).toHaveBeenCalledOnce();
    document.removeEventListener("keydown", leave);
  });

  it("ranks the processes of every conversation together in the flat list", async () => {
    answer({ data: [LOGIN, DOCS] });
    const { user } = render(<ProcessesSection />);
    await user.click(screen.getByRole("radio", { name: "Flat list" }));

    expect(rowTexts()).toEqual([
      ["Process", "Conversation", "PID", "CPU", "Memory"],
      ["Total3 processes", "118%", "1.4 GB"],
      ["rustc", "Login · web", "12", "95%", "120 MB"],
      ["node vite.js detached", "Docs · site", "13", "20%", "900 MB"],
      ["claude", "Login · web", "11", "3%", "400 MB"],
    ]);
  });

  it("opens a conversation from its total or from one of its processes", async () => {
    answer({ data: [DOCS] });
    const { user } = render(<ProcessesSection />);
    await user.click(screen.getByRole("button", { name: "Docs · site" }));
    expect(navigateToConversation).toHaveBeenLastCalledWith(navigate, 2, 6, { featureKnown: true });

    await user.click(screen.getByRole("radio", { name: "Flat list" }));
    await user.click(screen.getByRole("button", { name: "Docs · site" }));
    expect(navigateToConversation).toHaveBeenCalledTimes(2);
  });

  it("stacks the details under the names on a phone", async () => {
    phone.current = true;
    answer({ data: [DOCS] });
    const { user } = render(<ProcessesSection />);
    expect(rowTexts()).toEqual([
      ["Process", "CPU", "Memory"],
      ["Total1 process", "20%", "900 MB"],
      ["Docssite · 1 process", "20%", "900 MB"],
      ["node vite.js detached", "20%", "900 MB"],
    ]);

    await user.click(screen.getByRole("radio", { name: "Flat list" }));
    expect(rowTexts()).toEqual([
      ["Process", "CPU", "Memory"],
      ["Total1 process", "20%", "900 MB"],
      ["node vite.js detachedDocs · site", "20%", "900 MB"],
    ]);
  });

  it("marks the agent with its provider's logo and each conversation with its project", () => {
    answer({ data: [LOGIN, DOCS] });
    render(<ProcessesSection />);
    const row = (name: RegExp): HTMLElement => screen.getByRole("row", { name });
    expect(row(/claude/).querySelector("[data-logo=claude_code]")).toBeInTheDocument();
    expect(row(/rustc/).querySelector("[data-logo]")).not.toBeInTheDocument();
    expect(row(/Login · web/).querySelector("[data-project='1']")).toBeInTheDocument();
    expect(row(/Docs · site/).querySelector("[data-project='2']")).toBeInTheDocument();
  });

  it("shows a loading state, then says when nothing runs", () => {
    answer({});
    const { rerender } = render(<ProcessesSection />);
    expect(screen.getByRole("status", { name: "Measuring CPU and memory" })).toBeInTheDocument();

    answer({ data: [] });
    rerender(<ProcessesSection />);
    expect(screen.getByText(/^Nothing is running\./)).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });

  it("comes back as it was left after a failed measure", async () => {
    answer({ data: [LOGIN, DOCS] });
    const { user, rerender } = render(<ProcessesSection />);
    await user.click(screen.getByRole("button", { name: "Memory" }));
    await user.click(screen.getByRole("button", { name: "Collapse Login" }));
    await user.type(screen.getByRole("textbox"), "site");
    const left = rowTexts();

    answer({ error: new Error("no table") });
    rerender(<ProcessesSection />);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    answer({ data: [LOGIN, DOCS] });
    rerender(<ProcessesSection />);
    expect(rowTexts()).toEqual(left);
    await user.clear(screen.getByRole("textbox"));
    expect(screen.getByRole("button", { name: "Expand Login" })).toBeInTheDocument();
  });

  it("reports a failed measure instead of the last figures", () => {
    answer({ data: [LOGIN], error: new Error("no table") });
    render(<ProcessesSection />);
    expect(screen.getByText("no table")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
