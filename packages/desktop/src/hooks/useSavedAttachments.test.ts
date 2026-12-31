// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { createElement, StrictMode, type JSXElementConstructor, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/api/generated";
import { serviceError } from "@/components/settings/custom-tabs/custom-tabs-fixtures";
import {
  WorkspaceActivityProvider,
  createWorkspaceActivity,
} from "@/components/workspace-pool/workspace-activity";
import { resetAttachmentDraftsForTest } from "@/lib/prompt-attachment-drafts";
import { useImageAttachments, type ImageAttachment } from "./useImageAttachments";
import { useSavedAttachments } from "./useSavedAttachments";

vi.mock("@/api/generated", async (original) => ({
  ...(await original<typeof api>()),
  listDraftAttachments: vi.fn(),
  getDraftAttachment: vi.fn(),
  saveDraftAttachment: vi.fn(),
  deleteDraftAttachment: vi.fn(),
}));

function image(id: string): ImageAttachment {
  return {
    id,
    fileName: `${id}.png`,
    base64: "AAAA",
    mimeType: "image/png",
    kind: "image",
    previewUrl: "data:image/png;base64,AAAA",
  };
}

/** What the service holds, by conversation. */
const service = new Map<number, string[]>();
const inFlight = { current: false };

// Each test has its own conversation: what waits to be written is per window.
let featureId = 100;

function mount(
  id = featureId,
  options: { hasSaved?: boolean; strict?: boolean; wrapper?: JSXElementConstructor<Wrapped> } = {},
) {
  return renderHook(
    (props: { id: number; hasSaved: boolean }) => {
      const files = useImageAttachments();
      const saved = useSavedAttachments(
        `feature:${props.id}`,
        { featureId: props.id, hasSaved: props.hasSaved, sendInFlightRef: inFlight },
        files.attachments,
        files.restoreAttachments,
      );
      return { ...files, ...saved };
    },
    {
      initialProps: { id, hasSaved: options.hasSaved ?? (service.get(id) ?? []).length > 0 },
      wrapper: options.strict ? StrictMode : options.wrapper,
    },
  );
}

type Wrapped = { children: ReactNode };
type View = ReturnType<typeof mount>;
const ids = (view: View): string[] => view.result.current.attachments.map((file) => file.id);
const settle = (): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
const attach = (view: View, ...names: string[]): void =>
  act(() =>
    view.result.current.restoreAttachments([
      ...view.result.current.attachments,
      ...names.map(image),
    ]),
  );
/** The app starts again: nothing is left in memory. */
const restart = (view: View): void => {
  view.unmount();
  resetAttachmentDraftsForTest();
};

beforeEach(() => {
  vi.useFakeTimers();
  featureId += 10;
  inFlight.current = false;
  service.clear();
  vi.mocked(api.listDraftAttachments).mockImplementation(async (id) =>
    (service.get(id) ?? []).map((name) => ({
      id: name,
      file_name: `${name}.png`,
      mime_type: "image/png",
      kind: "image" as const,
    })),
  );
  vi.mocked(api.getDraftAttachment).mockImplementation(async (id, name) => {
    if (!service.get(id)?.includes(name)) throw serviceError(404, "NOT_FOUND", "gone");
    return { data: "AAAA" };
  });
  vi.mocked(api.saveDraftAttachment).mockImplementation(async (id, name) => {
    service.set(id, [...(service.get(id) ?? []), name]);
    return { success: true };
  });
  vi.mocked(api.deleteDraftAttachment).mockImplementation(async (id, name) => {
    service.set(
      id,
      (service.get(id) ?? []).filter((held) => held !== name),
    );
    return { success: true };
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  resetAttachmentDraftsForTest();
});

describe("useSavedAttachments", () => {
  it.each([false, true])(
    "brings an unsent image back after a restart (strict: %s)",
    async (strict) => {
      const first = mount(featureId, { strict });
      attach(first, "a", "b");
      // Left at once: saved all the same.
      restart(first);
      await settle();
      expect(service.get(featureId)).toEqual(["a", "b"]);

      const second = mount(featureId, { strict });
      expect(second.result.current.isRestoring).toBe(true);
      await settle();
      expect(second.result.current.isRestoring).toBe(false);
      expect(second.result.current.attachments).toEqual([image("a"), image("b")]);
      expect(api.saveDraftAttachment).toHaveBeenCalledTimes(2);
      expect(api.deleteDraftAttachment).not.toHaveBeenCalled();
    },
  );

  it("forgets an image taken off, and only that one", async () => {
    service.set(featureId, ["a", "b"]);
    const view = mount();
    await settle();
    act(() => view.result.current.removeAttachment("a"));
    restart(view);
    // Opened again before that was written.
    const again = mount();
    await settle();
    expect(ids(again)).toEqual(["b"]);
    expect(service.get(featureId)).toEqual(["b"]);
  });

  it("puts what was attached during the load after what is saved", async () => {
    service.set(featureId, ["a"]);
    const view = mount();
    attach(view, "new");
    await settle();
    await settle();
    expect(ids(view)).toEqual(["a", "new"]);
    expect(service.get(featureId)).toEqual(["a", "new"]);
  });

  it("does not write in this window what another conversation holds", async () => {
    const other = featureId + 1;
    service.set(other, ["b"]);
    const view = mount();
    attach(view, "a");
    view.rerender({ id: other, hasSaved: true });
    await settle();
    expect(ids(view)).toEqual(["b"]);
    view.rerender({ id: featureId, hasSaved: true });
    await settle();
    expect(ids(view)).toEqual(["a"]);
    expect(service).toEqual(
      new Map([
        [other, ["b"]],
        [featureId, ["a"]],
      ]),
    );
  });

  it("keeps an image saved until its prompt is delivered", async () => {
    const view = mount();
    attach(view, "a");
    await settle();
    inFlight.current = true;
    act(() => view.result.current.clearAttachments());
    attach(view, "next");
    await settle();
    expect(service.get(featureId)).toEqual(["a"]);

    inFlight.current = false;
    act(() => view.result.current.saveAttachments());
    await settle();
    expect(service.get(featureId)).toEqual(["next"]);
  });

  it("writes nothing when an image is sent as soon as attached", async () => {
    const view = mount();
    attach(view, "a");
    act(() => view.result.current.clearAttachments());
    await settle();
    expect(api.saveDraftAttachment).not.toHaveBeenCalled();
    expect(api.deleteDraftAttachment).not.toHaveBeenCalled();
  });

  it("does not bring back what this composer already sent", async () => {
    const view = mount();
    attach(view, "a");
    await settle();
    view.rerender({ id: featureId, hasSaved: true });
    act(() => view.result.current.clearAttachments());
    await settle();
    view.rerender({ id: featureId, hasSaved: false });
    view.rerender({ id: featureId, hasSaved: true });
    await settle();
    expect(ids(view)).toEqual([]);
    expect(api.listDraftAttachments).not.toHaveBeenCalled();
  });

  it("reads nothing while its workspace is hidden, then once it is shown", async () => {
    service.set(featureId, ["a"]);
    const activity = createWorkspaceActivity(false);
    const wrapper = ({ children }: Wrapped) =>
      createElement(WorkspaceActivityProvider, { value: activity }, children);
    const view = mount(featureId, { wrapper });
    await settle();
    expect(api.listDraftAttachments).not.toHaveBeenCalled();
    act(() => activity.set(true));
    await settle();
    expect(ids(view)).toEqual(["a"]);
  });

  it("drops what another screen of the conversation sent, and only that", async () => {
    const view = mount();
    attach(view, "a");
    await settle();
    view.rerender({ id: featureId, hasSaved: true });
    service.set(featureId, []);
    attach(view, "new");
    view.rerender({ id: featureId, hasSaved: false });
    await settle();
    expect(ids(view)).toEqual(["new"]);
    expect(service.get(featureId)).toEqual(["new"]);
    expect(api.deleteDraftAttachment).not.toHaveBeenCalled();
  });

  it("keeps a file attached while it asks what another screen sent", async () => {
    const view = mount();
    attach(view, "a");
    await settle();
    view.rerender({ id: featureId, hasSaved: true });
    let answer = (_files: []): void => {};
    vi.mocked(api.listDraftAttachments).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    view.rerender({ id: featureId, hasSaved: false });
    await settle();
    attach(view, "late");
    await settle();
    await act(async () => answer([]));
    expect(ids(view)).toEqual(["late"]);
  });

  it("writes a file again, with the next change, after a save that failed", async () => {
    vi.mocked(api.saveDraftAttachment).mockRejectedValueOnce(new Error("timeout"));
    const view = mount();
    attach(view, "a");
    await settle();
    expect(service.get(featureId)).toBeUndefined();
    attach(view, "b");
    await settle();
    expect(service.get(featureId)).toEqual(["a", "b"]);
  });

  it("deletes a file taken off after a save that may have gone through", async () => {
    vi.mocked(api.saveDraftAttachment).mockImplementationOnce(async (id, name) => {
      service.set(id, [name]);
      throw new Error("timeout");
    });
    const view = mount();
    attach(view, "a");
    await settle();
    act(() => view.result.current.removeAttachment("a"));
    await settle();
    expect(service.get(featureId)).toEqual([]);
  });

  it("forgets what was sent without waiting: the app may quit just after", async () => {
    const view = mount();
    attach(view, "a");
    await settle();
    inFlight.current = true;
    act(() => view.result.current.clearAttachments());
    inFlight.current = false;
    await act(async () => view.result.current.saveAttachments());
    expect(service.get(featureId)).toEqual([]);
  });
});
