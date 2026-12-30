import { useRef, useState, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@/test-utils";
import { TranscriptList } from "@/components/transcript-list/TranscriptList";
import { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import { TranscriptLayout } from "@/test/transcript-layout";
import type { DisplayItem } from "@/types/agent-stream";
import { useFirstRowEntrance } from "./useLaunchMotion";

beforeEach(() => new TranscriptLayout().install());
afterEach(() => vi.restoreAllMocks());

function Launch(): ReactElement {
  const ref = useRef<HTMLButtonElement>(null);
  const [live, setLive] = useState(true);
  useFirstRowEntrance(ref, live);
  return (
    <button ref={ref} onClick={() => setLive(false)}>
      fold
    </button>
  );
}

const items = ["launch", "first"].map((key): DisplayItem => ({
  kind: "block",
  key,
  block: { id: key, type: "text", content: key },
}));
const renderItem = (item: DisplayItem) => (item.key === "launch" ? <Launch /> : item.key);

it("fades in the first row and the working cursor when the launch folds", () => {
  render(
    <TranscriptList
      scroll={new TranscriptScroll(() => false)}
      items={items}
      renderItem={renderItem}
      header={null}
      footer="Working"
    />,
  );
  const faded: (string | null)[] = [];
  vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(function (this: HTMLElement) {
    faded.push(this.textContent);
    return {} as Animation;
  });

  fireEvent.click(screen.getByRole("button", { name: "fold" }));
  expect(faded).toEqual(["first", "Working"]);
});
