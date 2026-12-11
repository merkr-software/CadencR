import { createRef, type RefObject } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, createTestQueryClient, render, screen } from "@/test-utils";
import { getGetFeatureQueryKey, type Feature, type FeatureStatus } from "@/api/generated";
import {
  createWorkspaceActivity,
  WorkspaceActivityProvider,
} from "@/components/workspace-pool/workspace-activity";
import { AgentSessionProvider, type AgentSessionContextValue } from "./agent-session-context";
import { ContentCompactedNotice } from "./ContentCompactedNotice";

const formFactor = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/useIsMobile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useIsMobile")>()),
  isMobileViewport: () => formFactor.phone,
}));

// UTC, shown in local time: 10:00 is November 20 from UTC-10 to UTC+13.
const COMPACTED_AT = "2026-11-20 10:00:00";

const session: AgentSessionContextValue = {
  wsSessionId: "ws-feature-7",
  featureId: null,
  sendPrompt: () => {},
  openModelPicker: () => {},
};

function feature(status: FeatureStatus, contentCompactedAt: string | null): Feature {
  return {
    id: 7,
    uuid: "feature-uuid-7",
    project_id: 1,
    title: "Old conversation",
    type: "ws-session",
    status,
    is_pinned: false,
    created_at: "2026-09-01 10:00:00",
    content_compacted_at: contentCompactedAt,
  };
}

function renderNotice(value: Feature, activity = createWorkspaceActivity(true)) {
  const queryClient = createTestQueryClient();
  // The open conversation's top bar keeps this feature fresh; no request here.
  queryClient.setQueryDefaults(getGetFeatureQueryKey(value.id), { staleTime: Infinity });
  queryClient.setQueryData(getGetFeatureQueryKey(value.id), value);
  const composerInput = createRef<HTMLTextAreaElement>();
  const composerRef: RefObject<{ focusInput: () => void }> = {
    current: { focusInput: () => composerInput.current?.focus() },
  };
  const view = render(
    <WorkspaceActivityProvider value={activity}>
      <AgentSessionProvider value={{ ...session, featureId: value.id }}>
        <ContentCompactedNotice composerRef={composerRef} />
        <textarea ref={composerInput} aria-label="Composer" />
      </AgentSessionProvider>
    </WorkspaceActivityProvider>,
    { queryClient },
  );
  return { ...view, activity };
}

describe("ContentCompactedNotice", () => {
  beforeEach(() => {
    formFactor.phone = false;
  });

  it("says when an archived conversation was compacted and what was removed", () => {
    renderNotice(feature("archived", COMPACTED_AT));

    const note = screen.getByRole("note");
    expect(note).toHaveTextContent("Conversation compacted on November 20, 2026");
    expect(note).toHaveTextContent("Images and large tool outputs were removed to save space.");
    expect(note).toHaveTextContent("Messages and tool calls are kept.");
  });

  it("stays shown once the conversation is un-archived", () => {
    renderNotice(feature("active", COMPACTED_AT));

    expect(screen.getByRole("note")).toHaveTextContent("November 20, 2026");
  });

  it("shows nothing for a conversation whose content is whole", () => {
    renderNotice(feature("archived", null));

    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  it("hides when closed and comes back the next time the conversation is opened", async () => {
    const { user, activity } = renderNotice(feature("active", COMPACTED_AT));

    await user.click(screen.getByRole("button", { name: "Hide until reopened" }));
    expect(screen.queryByRole("note")).not.toBeInTheDocument();

    act(() => activity.set(false));
    act(() => activity.set(true));
    expect(screen.getByRole("note")).toBeInTheDocument();
  });

  it("hands keyboard focus to the composer when closed", async () => {
    const { user } = renderNotice(feature("active", COMPACTED_AT));

    screen.getByRole("button", { name: "Hide until reopened" }).focus();
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Composer" })).toHaveFocus();
  });

  it("leaves the composer unfocused on phone, where focus raises the keyboard", async () => {
    formFactor.phone = true;
    const { user } = renderNotice(feature("active", COMPACTED_AT));

    await user.click(screen.getByRole("button", { name: "Hide until reopened" }));

    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Composer" })).not.toHaveFocus();
  });
});
