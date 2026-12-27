import { describe, expect, it, vi } from "vitest";
import type { ImageAttachment } from "@/hooks/useImageAttachments";
import { mergedRestoredText, promptBarHandle } from "./agent-prompt-bar-handle";

function target(typed: string, attachments: ImageAttachment[] = []) {
  return {
    editorRef: { current: { setText: vi.fn(), focus: vi.fn() } as never },
    textRef: { current: typed },
    restoringDraftRef: { current: false },
    interactedRef: { current: false },
    setText: vi.fn(),
    saveDraft: vi.fn(),
    attachments,
    restoreAttachments: vi.fn(),
  };
}

describe("prompt bar handle", () => {
  it("puts a prompt that was not sent before what was typed since, never over it", () => {
    expect(mergedRestoredText("first prompt", "")).toBe("first prompt");
    expect(mergedRestoredText("", "typed since")).toBe("typed since");
    expect(mergedRestoredText("first prompt", "typed since")).toBe("first prompt\n\ntyped since");
  });

  it("gives back the attachments too, after the ones already there", () => {
    const kept: ImageAttachment = {
      id: "a",
      fileName: "kept.png",
      base64: "AA",
      mimeType: "image/png",
      kind: "image",
      previewUrl: "blob:kept",
    };
    const composer = target("typed since", [kept]);
    promptBarHandle(composer).restorePrompt({
      text: "",
      attachments: [
        { base64: "BB", fileName: "shot.png", kind: "image", mimeType: "image/png" },
        { base64: "CC", fileName: "notes.txt", kind: "text", mimeType: "text/plain" },
      ],
    });
    expect(composer.setText).toHaveBeenCalledWith("typed since");
    const restored = composer.restoreAttachments.mock.calls[0]?.[0] as ImageAttachment[];
    expect(restored.map((item) => item.fileName)).toEqual(["kept.png", "shot.png", "notes.txt"]);
    expect(restored[1]?.previewUrl).toBe("data:image/png;base64,BB");
    expect(restored[2]?.previewUrl).toBe("");
  });
});
