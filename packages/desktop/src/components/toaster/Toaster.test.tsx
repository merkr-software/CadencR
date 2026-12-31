import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useGlobalShortcut } from "@/hooks/useGlobalShortcut";
import { useIsMobile } from "@/hooks/useIsMobile";
import { localizedToastText } from "@/lib/i18n/toast-text";
import { toast } from "@/lib/toast";
import { TOAST_EXIT_MS, useToastStore } from "@/lib/toast/store";
import { act, fireEvent, render, renderHook, screen, within } from "@/test-utils";
import { Toaster } from "./Toaster";

vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: vi.fn(() => false) }));

const LONG = { duration: Infinity };
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const cards = () => [...document.querySelectorAll<HTMLElement>("[data-toast]")];
const cardOf = (title: string): HTMLElement => {
  const card = screen.getByText(title).closest<HTMLElement>("[data-toast]");
  if (!card) throw new Error(`No toast says ${title}`);
  return card;
};
const closeOf = (title: string) =>
  within(cardOf(title)).getByRole("button", { name: "Close toast" });

function setVisible(visible: boolean): void {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(visible ? "visible" : "hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(useIsMobile).mockReturnValue(false);
  toast.dismiss();
  useToastStore.setState({ toasts: [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("closing a toast", () => {
  it.each(["success", "error", "loading"] as const)(
    "has a close button when it is a %s",
    (tone) => {
      render(<Toaster />);
      act(() => void toast[tone]("Something", LONG));
      fireEvent.click(closeOf("Something"));
      pass(TOAST_EXIT_MS);

      expect(cards()).toHaveLength(0);
    },
  );

  it("clears all of them, past the three that show", () => {
    render(<Toaster />);
    act(() => {
      for (const title of ["One", "Two", "Three", "Four", "Five"]) toast.error(title, LONG);
    });
    expect(cards()).toHaveLength(3);
    // The latest, in the order they came: the oldest stays by the anchor.
    expect(cards().map((card) => card.textContent)).toEqual(["Three", "Four", "Five"]);

    fireEvent.click(screen.getByRole("button", { name: "2 more" }));
    expect(cards()).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    pass(TOAST_EXIT_MS);
    expect(cards()).toHaveLength(0);
  });

  it("clears them from the keyboard", () => {
    render(<Toaster />);
    act(() => void toast.error("One", LONG));
    const press = { key: "x", code: "KeyX", keyCode: 88, altKey: true };
    fireEvent.keyDown(document, { ...press, ctrlKey: true });
    fireEvent.keyDown(document, { ...press, metaKey: true });
    pass(TOAST_EXIT_MS);

    expect(cards()).toHaveLength(0);
  });
});

describe("a toast's button", () => {
  it("closes the toast once it has run", () => {
    const onClick = vi.fn();
    render(<Toaster />);
    act(() => void toast.success("Archived", { ...LONG, action: { label: "Undo", onClick } }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    pass(TOAST_EXIT_MS);

    expect(onClick).toHaveBeenCalledOnce();
    expect(cards()).toHaveLength(0);
  });

  it("leaves the stage its handler moved the toast to", () => {
    const onClick = () => void toast.loading("Restoring…", { id: "archive" });
    render(<Toaster />);
    act(
      () => void toast.success("Archived", { id: "archive", action: { label: "Undo", onClick } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    pass(TOAST_EXIT_MS);

    expect(cardOf("Restoring…")).toBeVisible();
  });
});

describe("repeats", () => {
  it("counts them on the toast already there", () => {
    render(<Toaster />);
    act(() => {
      for (let i = 0; i < 10; i += 1) toast.info("Device connected", LONG);
    });

    expect(cards()).toHaveLength(1);
    expect(screen.getByLabelText("10 times")).toHaveTextContent("×10");
  });
});

describe("time on screen", () => {
  it("runs out", () => {
    render(<Toaster />);
    act(() => void toast.success("Saved"));
    pass(3_900);
    expect(cards()).toHaveLength(1);
    pass(200 + TOAST_EXIT_MS);
    expect(cards()).toHaveLength(0);
  });

  it("never replays what went well when the window comes back, but keeps what asks for something", () => {
    render(<Toaster />);
    setVisible(false);
    act(() => {
      toast.success("Device connected");
      toast.error("Push failed");
    });
    pass(60_000);
    setVisible(true);

    expect(screen.queryByText("Device connected")).toBeNull();
    expect(cardOf("Push failed")).toBeVisible();
    pass(8_000 + TOAST_EXIT_MS);
    expect(cards()).toHaveLength(0);
  });

  it("stops for every toast while the pointer is on one, then leaves a moment to come back", () => {
    render(<Toaster />);
    act(() => {
      toast.success("One");
      toast.success("Two");
    });
    pass(3_900);
    fireEvent.pointerEnter(cardOf("One").closest(".toast-stack")!, { pointerType: "mouse" });
    pass(60_000);
    expect(cards()).toHaveLength(2);
    fireEvent.pointerLeave(cardOf("One").closest(".toast-stack")!);
    pass(900);
    expect(cards()).toHaveLength(2);
    pass(200 + TOAST_EXIT_MS);
    expect(cards()).toHaveLength(0);
  });

  it("stops while the keyboard is on one, and gives the focus back once it is closed", () => {
    render(
      <>
        <input aria-label="Composer" />
        <Toaster />
      </>,
    );
    act(() => {
      toast.success("One");
      toast.success("Two");
    });
    act(() => screen.getByLabelText("Composer").focus());
    act(() => closeOf("One").focus());
    pass(60_000);
    expect(cards()).toHaveLength(2);

    fireEvent.click(closeOf("One"));
    pass(TOAST_EXIT_MS);
    expect(screen.getByLabelText("Composer")).toHaveFocus();
    // The other one's time runs again.
    pass(4_000 + TOAST_EXIT_MS);
    expect(cards()).toHaveLength(0);
  });

  it("runs again when the button with the focus goes with a stage of its toast", () => {
    render(<Toaster />);
    const action = { label: "Retry", onClick: () => void toast.success("Pushed", { id: "push" }) };
    act(() => void toast.error("Push failed", { id: "push", action }));
    const retry = screen.getByRole("button", { name: "Retry" });
    act(() => retry.focus());
    fireEvent.click(retry);
    pass(4_000 + TOAST_EXIT_MS);

    expect(cards()).toHaveLength(0);
  });

  it("goes on with the first toast when the keyboard asks for the others", () => {
    render(
      <>
        <input aria-label="Composer" />
        <Toaster />
      </>,
    );
    act(() => {
      for (const title of ["One", "Two", "Three", "Four"]) toast.error(title, LONG);
    });
    act(() => screen.getByLabelText("Composer").focus());
    const more = screen.getByRole("button", { name: "1 more" });
    act(() => more.focus());
    fireEvent.click(more);
    expect(closeOf("One")).toHaveFocus();

    fireEvent.click(closeOf("One"));
    expect(screen.getByLabelText("Composer")).toHaveFocus();
  });

  it("leaves the focus where the user was typing when the pointer asks for the others", () => {
    render(
      <>
        <input aria-label="Composer" />
        <Toaster />
      </>,
    );
    act(() => {
      for (const title of ["One", "Two", "Three", "Four"]) toast.error(title, LONG);
    });
    act(() => screen.getByLabelText("Composer").focus());
    fireEvent.click(screen.getByRole("button", { name: "1 more" }));

    expect(screen.getByLabelText("Composer")).toHaveFocus();
  });

  describe("with a menu one of the toasts opened over the page", () => {
    function showWithMenu(): { composer: HTMLElement; menu: HTMLElement } {
      render(
        <>
          <input aria-label="Composer" />
          <Toaster />
        </>,
      );
      act(() => {
        toast("Install a server", {
          id: "server",
          description: createPortal(<button type="button">typescript</button>, document.body),
        });
      });
      const composer = screen.getByLabelText("Composer");
      act(() => composer.focus());
      act(() => closeOf("Install a server").focus());
      return { composer, menu: screen.getByRole("button", { name: "typescript" }) };
    }

    it("leaves the focus in the menu, and time stopped", () => {
      const { menu } = showWithMenu();
      act(() => menu.focus());
      act(() => void toast.success("Saved"));
      expect(menu).toHaveFocus();
      pass(60_000);

      expect(menu).toHaveFocus();
      expect(cardOf("Saved")).toBeVisible();
    });

    it("still gives the focus back to where the user was before the toast", () => {
      const { composer, menu } = showWithMenu();
      act(() => menu.focus());
      act(() => closeOf("Install a server").focus());
      fireEvent.click(closeOf("Install a server"));

      expect(composer).toHaveFocus();
    });

    it("runs time again once the pointer left through the menu", () => {
      const { composer, menu } = showWithMenu();
      act(() => composer.focus());
      const stack = cardOf("Install a server").closest(".toast-stack")!;
      fireEvent.pointerEnter(stack, { pointerType: "mouse" });
      // To the menu, which then closes under it: nothing more is sent.
      fireEvent.pointerLeave(stack, { pointerType: "mouse", relatedTarget: menu });
      pass(60_000);

      expect(cards()).toHaveLength(0);
    });
  });

  it("starts over when the toast is shown again", () => {
    render(<Toaster />);
    act(() => void toast.success("Saved"));
    pass(3_000);
    act(() => void toast.success("Saved"));
    pass(3_000);

    expect(cards()).toHaveLength(1);
  });
});

describe("a full stack under the pointer", () => {
  it("takes no toast away for a new one until the pointer leaves", () => {
    render(<Toaster />);
    act(() => {
      for (const title of ["One", "Two", "Three"]) toast.error(title, LONG);
    });
    const stack = cardOf("One").closest(".toast-stack")!;
    const titles = () => cards().map((card) => card.textContent);
    fireEvent.pointerEnter(stack, { pointerType: "mouse" });
    act(() => void toast.error("Four", LONG));
    expect(titles()).toEqual(["One", "Two", "Three"]);
    expect(screen.getByRole("button", { name: "1 more" })).toBeVisible();

    // One closed makes room for it, past the others.
    fireEvent.click(closeOf("Two"));
    pass(TOAST_EXIT_MS);
    expect(titles()).toEqual(["One", "Three", "Four"]);

    act(() => void toast.error("Five", LONG));
    fireEvent.pointerLeave(stack);
    expect(titles()).toEqual(["Three", "Four", "Five"]);
  });
});

describe("over a dialog", () => {
  it("leaves the dialog open when a toast is used", () => {
    const onOpenChange = vi.fn();
    render(
      <>
        <Toaster />
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Settings</DialogTitle>
          </DialogContent>
        </Dialog>
      </>,
    );
    pass(0);
    act(() => void toast.error("Failed", LONG));
    const close = within(cardOf("Failed")).getByRole("button", {
      name: "Close toast",
      hidden: true,
    });
    fireEvent.pointerDown(close);
    fireEvent.mouseDown(close);
    fireEvent.click(close);
    pass(TOAST_EXIT_MS);

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(0);
  });
});

describe("on the phone layout", () => {
  beforeEach(() => vi.mocked(useIsMobile).mockReturnValue(true));

  function showThree(): void {
    render(<Toaster />);
    act(() => {
      toast.error("One", { ...LONG, description: "Its detail" });
      toast.success("Two", LONG);
      toast.warning("Three", LONG);
    });
  }
  const openAll = () => fireEvent.click(screen.getByTitle("Show the whole message"));

  it("folds them all in one pill, the latest in front", () => {
    showThree();

    expect(cards()).toHaveLength(1);
    expect(cardOf("Three")).toHaveTextContent("+2");
  });

  it("opens them in full, newest first, and folds back on a tap elsewhere", () => {
    showThree();
    openAll();
    expect(cards().map((card) => card.getAttribute("data-tone"))).toEqual([
      "warning",
      "success",
      "error",
    ]);
    expect(screen.getByText("Its detail")).toBeVisible();

    fireEvent.pointerDown(document.body);
    expect(cards()).toHaveLength(1);
  });

  it("folds back on Escape, which goes no further", () => {
    const onEscape = vi.fn();
    render(<div onKeyDown={onEscape} data-testid="page" />);
    showThree();
    openAll();
    fireEvent.keyDown(screen.getByTestId("page"), { key: "Escape" });

    expect(cards()).toHaveLength(1);
    expect(onEscape).not.toHaveBeenCalled();
  });

  it.each(["before", "after"] as const)(
    "keeps Escape from a shortcut of the page bound %s it opened",
    (order) => {
      const onEscape = vi.fn();
      const bind = () => renderHook(() => useGlobalShortcut("Escape", onEscape));
      if (order === "before") bind();
      showThree();
      openAll();
      if (order === "after") bind();
      fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
      expect(cards()).toHaveLength(1);
      expect(onEscape).not.toHaveBeenCalled();

      fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
      expect(onEscape).toHaveBeenCalledOnce();
    },
  );

  it("goes on with the newest toast when it is opened from the keyboard", () => {
    showThree();
    const pill = screen.getByTitle("Show the whole message");
    act(() => pill.focus());
    fireEvent.click(pill);

    expect(closeOf("Three")).toHaveFocus();
  });

  it("is not thrown by a finger that scrolls a menu it opened", () => {
    render(<Toaster />);
    act(
      () =>
        void toast("Install a server", {
          ...LONG,
          description: createPortal(<button type="button">typescript</button>, document.body),
        }),
    );
    openAll();
    const card = cardOf("Install a server");
    card.setPointerCapture = vi.fn();
    const menu = screen.getByRole("button", { name: "typescript" });
    const at = (x: number) => ({ pointerId: 1, pointerType: "touch", clientX: x, clientY: 30 });
    fireEvent.pointerDown(menu, at(200));
    fireEvent.pointerMove(menu, at(80));
    fireEvent.pointerUp(menu, at(80));
    pass(TOAST_EXIT_MS);

    expect(cardOf("Install a server")).toBeVisible();
    expect(card.setPointerCapture).not.toHaveBeenCalled();
  });

  it("stays open while a menu one of its toasts opened is used", () => {
    render(<Toaster />);
    act(
      () =>
        void toast("Install a server", {
          ...LONG,
          description: createPortal(<button type="button">typescript</button>, document.body),
        }),
    );
    openAll();
    fireEvent.pointerDown(screen.getByRole("button", { name: "typescript" }));

    expect(screen.getByRole("button", { name: "typescript" })).toBeInTheDocument();
  });

  it("keeps work in progress behind what happened, and brings its outcome forward", () => {
    render(<Toaster />);
    act(() => {
      toast.loading("Pushing…", { id: "push" });
      toast.error("Save failed", LONG);
      toast.loading("Archiving…");
    });
    expect(cardOf("Save failed")).toHaveTextContent("+2");
    act(() => void toast.success("Pushed", { id: "push" }));

    expect(cards()).toHaveLength(1);
    expect(cardOf("Pushed")).toHaveTextContent("+2");
  });

  it("keeps the same work in front when another one moves on", () => {
    render(<Toaster />);
    act(() => {
      toast.loading("Pushing…", { id: "push" });
      toast.loading("Archiving 1/9", { id: "archive" });
    });
    expect(cardOf("Archiving 1/9")).toBeVisible();
    act(() => void toast.loading("Pushing tags…", { id: "push" }));

    expect(cardOf("Archiving 1/9")).toBeVisible();
  });

  it("shows a line of detail on the pill, not a list of steps", () => {
    render(<Toaster />);
    act(
      () => void toast.error("Paused", { ...LONG, description: localizedToastText(() => "Why") }),
    );
    expect(cardOf("Paused")).toHaveTextContent("Why");
    act(() => void toast.error("Stopped", { ...LONG, description: <ul>Steps</ul> }));
    expect(cardOf("Stopped")).not.toHaveTextContent("Steps");
  });

  it("brings the next one forward when the pill is closed", () => {
    showThree();
    fireEvent.click(closeOf("Three"));
    pass(TOAST_EXIT_MS);

    expect(cards()).toHaveLength(1);
    expect(cardOf("Two")).toHaveTextContent("+1");
  });

  const swipe = (card: HTMLElement, pointerType: string, dx: number, dy: number) => {
    card.setPointerCapture = vi.fn();
    const at = (x: number, y: number) => ({ pointerId: 1, pointerType, clientX: x, clientY: y });
    fireEvent.pointerDown(card, at(200, 30));
    fireEvent.pointerMove(card, at(200 + dx / 2, 30 + dy / 2));
    fireEvent.pointerMove(card, at(200 + dx, 30 + dy));
    fireEvent.pointerUp(card, at(200 + dx, 30 + dy));
    pass(TOAST_EXIT_MS);
  };

  it.each([
    // From the pill, a finger has some 20px before the screen ends.
    ["up", 0, -18],
    ["left", -80, 0],
    ["right", 80, 0],
  ])("is thrown %s with a finger", (_way, dx, dy) => {
    render(<Toaster />);
    act(() => void toast.loading("Working…"));
    swipe(cardOf("Working…"), "touch", dx, dy);

    expect(cards()).toHaveLength(0);
  });

  it("is back in its place when it is shown again on its way out", () => {
    render(<Toaster />);
    act(() => void toast.error("Sync failed", { ...LONG, id: "sync" }));
    const card = cardOf("Sync failed");
    card.setPointerCapture = vi.fn();
    const at = (x: number) => ({ pointerId: 1, pointerType: "touch", clientX: x, clientY: 30 });
    fireEvent.pointerDown(card, at(200));
    fireEvent.pointerMove(card, at(100));
    fireEvent.pointerUp(card, at(100));
    expect(card.style.translate).not.toBe("");
    act(() => void toast.error("Sync failed", { ...LONG, id: "sync" }));

    expect(cardOf("Sync failed").style.translate).toBe("");
  });

  it("stays put when it is pulled down or dragged with a mouse", () => {
    render(<Toaster />);
    act(() => void toast.loading("Working…"));
    swipe(cardOf("Working…"), "touch", 0, 90);
    swipe(cardOf("Working…"), "mouse", -200, 0);

    expect(cardOf("Working…")).toBeVisible();
  });
});

describe("the crash screen's toaster", () => {
  it("shows only what comes after the crash, until it is closed", () => {
    toast.error("Before");
    render(<Toaster standalone />);
    expect(cards()).toHaveLength(0);

    act(() => void toast.success("Report copied"));
    pass(60_000);
    expect(cardOf("Report copied")).toBeVisible();
  });

  it("tells no shortcut, as none runs there", () => {
    render(<Toaster standalone />);
    act(() => {
      toast.error("One");
      toast.error("Two");
    });

    expect(screen.getByRole("button", { name: "Clear all" })).not.toHaveAttribute("title");
  });

  it("shows how the work that was running ended", () => {
    toast.loading("Pushing…", { id: "push" });
    render(<Toaster standalone />);
    act(() => void toast.success("Pushed", { id: "push" }));

    expect(cardOf("Pushed")).toBeVisible();
  });
});
