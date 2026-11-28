// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  knownImageSize,
  rememberImageSize,
  useImageSize,
  useKnownImageSize,
} from "./markdown-image-size";

describe("useKnownImageSize", () => {
  it("hands a learned size to every mounted renderer of the image", () => {
    // The opening tail preview and the list behind it render the same rows.
    const preview = renderHook(() => useKnownImageSize("agent-image:7:/tmp/qa/shared.png"));
    const list = renderHook(() => useKnownImageSize("agent-image:7:/tmp/qa/shared.png"));
    const other = renderHook(() => useKnownImageSize("agent-image:7:/tmp/qa/other.png"));
    expect(preview.result.current).toBeUndefined();

    act(() => rememberImageSize("agent-image:7:/tmp/qa/shared.png", { width: 1280, height: 800 }));

    expect(preview.result.current).toEqual({ width: 1280, height: 800 });
    expect(list.result.current).toEqual({ width: 1280, height: 800 });
    expect(other.result.current).toBeUndefined();
  });

  it("reads nothing without a key", () => {
    const { result } = renderHook(() => useKnownImageSize(undefined));
    expect(result.current).toBeUndefined();
  });
});

describe("useImageSize", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("decodes an unseen image once for all its renderers, keeping the size past an unmount", async () => {
    let finishDecode: () => void = () => {};
    let probes = 0;
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        naturalWidth = 0;
        naturalHeight = 0;
        constructor() {
          probes += 1;
        }
        decode(): Promise<void> {
          return new Promise((resolve) => {
            finishDecode = () => {
              this.naturalWidth = 1280;
              this.naturalHeight = 800;
              resolve();
            };
          });
        }
      },
    );
    const key = "agent-image:7:/tmp/qa/probe.png";
    // The tail preview and the list each hold their own object URL.
    const preview = renderHook(() => useImageSize(key, "blob:preview"));
    const list = renderHook(() => useImageSize(key, "blob:list"));
    expect(probes).toBe(1);
    expect(preview.result.current).toEqual({ status: "decoding" });

    // Scrolled away before the decode finished.
    preview.unmount();
    list.unmount();
    await act(async () => finishDecode());

    expect(knownImageSize(key)).toEqual({ width: 1280, height: 800 });
  });

  it("leaves bytes the decode refused to the image itself", async () => {
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        decode(): Promise<void> {
          return Promise.reject(new Error("EncodingError"));
        }
      },
    );
    const { result } = renderHook(() =>
      useImageSize("agent-image:7:/tmp/qa/refused.svg", "blob:refused"),
    );

    await waitFor(() => expect(result.current).toEqual({ status: "unsized" }));
  });
});
