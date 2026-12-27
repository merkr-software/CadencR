import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { installModalShield } from "./modal-shield";

const css = readFileSync(join(process.cwd(), "src/modal-shield.css"), "utf8");
const shield = () => document.querySelector<HTMLElement>("[data-modal-shield]");

describe("modal shield", () => {
  let root: HTMLElement;
  let style: HTMLElement;
  let uninstall: () => void;

  beforeEach(() => {
    style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    uninstall = installModalShield();
  });

  afterEach(() => {
    uninstall();
    root.remove();
    style.remove();
  });

  // The contract with Radix: if it stops writing on <body>, nothing would keep
  // a click outside a menu from reaching what is under it.
  it("covers the app, under the layer, for as long as a menu is open", async () => {
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Item</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
      { container: root },
    );
    expect(shield()).not.toBeVisible();

    await userEvent.click(screen.getByText("Open"));
    await waitFor(() => expect(shield()).toBeVisible());
    const follows = (node: Node, other: Node) =>
      Boolean(node.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(root, shield()!)).toBe(true);
    expect(follows(shield()!, screen.getByRole("menu"))).toBe(true);

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(shield()).not.toBeVisible());
  });

  it("keeps the app interactive and the toasts inert under a layer", async () => {
    render(<div data-sonner-toaster />, { container: root });
    const pointerEvents = (selector: string) =>
      getComputedStyle(document.querySelector(selector)!).pointerEvents;

    // What Radix does.
    document.body.style.pointerEvents = "none";
    await waitFor(() => expect(shield()).toBeVisible());
    expect(pointerEvents("body")).toBe("auto");
    expect(pointerEvents("[data-sonner-toaster]")).toBe("none");

    document.body.style.pointerEvents = "";
    await waitFor(() => expect(shield()).not.toBeVisible());
  });

  it("ignores the other styles written on <body>", async () => {
    await act(async () => {
      document.body.style.cursor = "col-resize";
    });
    expect(shield()).not.toBeVisible();
    document.body.style.cursor = "";
  });
});
