import { useEffect } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

it("unmounts a detached tree even when the renderer is imported during the test", async () => {
  const { render } = await import("@testing-library/react");
  const unmount = vi.fn();
  function Observer() {
    useEffect(() => unmount, []);
    return <span>Mounted</span>;
  }

  const container = document.createElement("div");
  render(<Observer />, { container });
  expect(container).toHaveTextContent("Mounted");
  expect(unmount).not.toHaveBeenCalled();

  onTestFinished(() => {
    expect(container).toBeEmptyDOMElement();
    expect(unmount).toHaveBeenCalledOnce();
  });
});
