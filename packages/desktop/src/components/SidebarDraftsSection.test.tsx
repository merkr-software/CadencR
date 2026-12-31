import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureDraft } from "@/api/generated";
import { useSidebarFilterStore } from "@/stores/sidebar-filter-store";
import { fireEvent, render, screen, waitFor } from "@/test-utils";
import { SidebarDraftsSection } from "./SidebarDraftsSection";

const mocks = vi.hoisted(() => ({
  drafts: [] as FeatureDraft[],
  remove: vi.fn(),
  go: vi.fn(),
  forget: vi.fn(),
  leave: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/ProjectBadge", () => ({ ProjectBadge: () => null }));
vi.mock("@/lib/conversation-route", () => ({ navigateToConversation: mocks.go }));
vi.mock("@/components/project-feature-navigation", () => ({
  forgetDeletedFeature: mocks.forget,
  leaveConversation: mocks.leave,
}));
vi.mock("@/hooks/useSidebarSections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useSidebarSections")>()),
  useSidebarSectionFold: () => ({ expanded: true, toggle: vi.fn() }),
}));
vi.mock("@/api/generated", async (importOriginal) => {
  const { useMutation } = await import("@tanstack/react-query");
  return {
    ...(await importOriginal<typeof import("@/api/generated")>()),
    useListFeatureDrafts: () => ({ data: mocks.drafts, error: null }),
    useListProjects: ({ query }: { query: { select: (projects: object[]) => unknown } }) => ({
      data: query.select([{ id: 1, name: "cadencr" }]),
    }),
    useDeleteFeature: ({ mutation }: { mutation: object }) =>
      useMutation({ mutationFn: mocks.remove, ...mutation }),
  };
});

const draft = (id: number, preview: string): FeatureDraft => ({
  id,
  project_id: 1,
  title: "",
  preview,
  created_at: "2026-12-30 10:00:00",
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.drafts = [draft(8, "Fix the login page"), draft(7, "")];
  mocks.remove.mockResolvedValue({ success: true });
  useSidebarFilterStore.setState(useSidebarFilterStore.getInitialState(), true);
});

describe("SidebarDraftsSection", () => {
  it("shows each draft's first line and its project, or that it only holds an attachment", () => {
    render(<SidebarDraftsSection activeFeatureId={null} />);
    expect(screen.getByText("Drafts")).toBeInTheDocument();
    expect(screen.getByText("Fix the login page")).toBeInTheDocument();
    expect(screen.getByText("Attachment")).toBeInTheDocument();
    expect(screen.getAllByText("cadencr")).toHaveLength(2);
  });

  it("is not there without a draft", () => {
    mocks.drafts = [];
    const { container } = render(<SidebarDraftsSection activeFeatureId={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("opens the conversation of a draft", () => {
    render(<SidebarDraftsSection activeFeatureId={null} />);
    fireEvent.click(screen.getByText("Fix the login page"));
    expect(mocks.go).toHaveBeenCalledWith(expect.anything(), 1, 8, { featureKnown: true });
  });

  it("deletes one only while nothing was sent in it, and leaves its screen", async () => {
    render(<SidebarDraftsSection activeFeatureId={8} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete the draft “Fix the login page”" }));
    await waitFor(() => expect(mocks.forget).toHaveBeenCalledWith(expect.anything(), 8));
    expect(mocks.remove.mock.calls[0]?.[0]).toEqual({ id: 8, params: { only_unused: true } });
    expect(mocks.leave).toHaveBeenCalledWith(expect.anything(), 1, null);
  });
});
