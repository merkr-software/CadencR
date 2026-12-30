import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ignoreAnimationIterations } from "./ignore-animation-iterations";

it("keeps React off animationiteration only, and leaves its other events working", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const listen = vi.spyOn(root, "addEventListener");
  ignoreAnimationIterations(root);
  const onClick = vi.fn();
  const reactRoot = createRoot(root);
  await act(async () => reactRoot.render(<button type="button" onClick={onClick} />));

  expect(listen.mock.calls.map(([type]) => type)).not.toContain("animationiteration");
  root.querySelector("button")?.click();
  expect(onClick).toHaveBeenCalledOnce();
  await act(async () => reactRoot.unmount());
  root.remove();
});
