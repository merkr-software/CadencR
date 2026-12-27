// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Diff, parsePatch, textAt, type DiffProps } from "../src/diff";
import { wholeFile } from "../src/diff/files";
import { bundledLanguages } from "../src/diff/shiki";

const PATCH = [
  "@@ -10,3 +10,4 @@ function start() {",
  " const a = 1;",
  "-const port = readPort(file);",
  "+const port = await readPort(path);",
  "+listen(port);",
  " return a;",
  "\\ No newline at end of file",
  "@@ -40,2 +41,2 @@",
  "-old",
  "+new",
  " end",
].join("\n");

/** The new file: 45 lines, those of the patch in their place. */
const FILE = Array.from({ length: 45 }, (_, index) => `line ${index + 1}`);
FILE.splice(
  9,
  4,
  "const a = 1;",
  "const port = await readPort(path);",
  "listen(port);",
  "return a;",
);
FILE.splice(40, 2, "new", "end");
const TEXT = `${FILE.join("\n")}\n`;

afterEach(cleanup);

const shadow = (): ShadowRoot => {
  const root = document.querySelector("diffs-container")?.shadowRoot;
  if (!root) throw new Error("no diff");
  return root;
};
const drawn = (): string[] =>
  [...shadow().querySelectorAll("[data-content] [data-line]")].map(
    (line) => line.textContent?.trimEnd() ?? "",
  );
async function show(props: Partial<DiffProps> = {}): Promise<void> {
  render(<Diff path="src/start.ts" patch={PATCH} {...props} />);
  await waitFor(() => expect(drawn().length).toBeGreaterThan(0));
}
const picked = (): string[] =>
  [...shadow().querySelectorAll("[data-content] [data-line][data-selected-line]")].map(
    (line) => line.textContent?.trimEnd() ?? "",
  );

describe("a patch", () => {
  it("numbers each line on the sides it is in", () => {
    const [first, second] = parsePatch(PATCH);
    expect(first?.heading).toBe("function start() {");
    expect(first?.lines.map((line) => [line.kind, line.old, line.new])).toEqual([
      ["context", 10, 10],
      ["del", 11, null],
      ["add", null, 11],
      ["add", null, 12],
      ["context", 12, 13],
    ]);
    expect(second?.lines[0]).toMatchObject({ old: 40, text: "old" });
  });

  it("gives the text of lines only when it shows them all", () => {
    const hunks = parsePatch(PATCH);
    expect(textAt(hunks, "new", 12, 13)).toBe("listen(port);\nreturn a;");
    expect(textAt(hunks, "new", 13, 41)).toBeNull();
    expect(textAt(hunks, "old", 40, 40)).toBe("old");
  });

  it("undone, gives the file as it was", () => {
    const whole = wholeFile("src/start.ts", PATCH, TEXT);
    expect(whole?.isPartial).toBe(false);
    expect(whole?.deletionLines.length).toBe(44);
    expect(whole?.deletionLines[10]).toBe("const port = readPort(file);\n");
    expect(whole?.deletionLines[39]).toBe("old\n");
    expect(whole?.deletionLines[43]).toBe("line 45\n");
  });

  it("is not completed with another text", () => {
    expect(wholeFile("src/start.ts", PATCH, TEXT.replace("listen", "close"))).toBeNull();
  });
});

describe("the view", () => {
  it("draws nothing for a patch without lines", () => {
    const { container } = render(<Diff path="a.ts" patch="" />);
    expect(container.innerHTML).toBe("");
  });

  it("colors a language it carries, and shows another one as it is", async () => {
    await show();
    expect(shadow().querySelectorAll("[data-content] span[style]").length).toBeGreaterThan(3);
    cleanup();
    await show({ path: "notes.cobol" });
    expect(drawn()).toContain("listen(port);");
  });

  it("puts a note under its line, and leaves out one on a hidden line", async () => {
    await show({
      notes: [
        { side: "new", line: 12, children: <p>Why here?</p> },
        { side: "new", line: 30, children: <p>Nowhere</p> },
      ],
    });
    const note = screen.getByText("Why here?");
    expect(note.parentElement?.slot).toBe("annotation-additions-12");
    expect(shadow().querySelector('slot[name="annotation-additions-12"]')).not.toBeNull();
    expect(screen.queryByText("Nowhere")).toBeNull();
  });
});

describe("picking lines with the keyboard", () => {
  const press = (key: string, more: object = {}): void => {
    fireEvent.keyDown(screen.getByRole("group"), { key, ...more });
  };

  it("goes from line to line, takes more with Shift, and gives them", async () => {
    const onPick = vi.fn();
    await show({ onPick });
    const view = screen.getByRole("group");
    vi.spyOn(view, "matches").mockReturnValue(true);
    press("ArrowDown");
    press("ArrowDown");
    expect(picked()).toEqual(["const port = readPort(file);"]);
    press("ArrowDown");
    press("ArrowDown", { shiftKey: true });
    expect(picked()).toEqual(["const port = await readPort(path);", "listen(port);"]);
    screen.getByText(/^Lines 11 to 12: const port/);
    press("c");
    expect(onPick).toHaveBeenCalledExactlyOnceWith({ side: "new", from: 11, to: 12 });
    expect(picked()).toEqual([]);
  });

  it("stays on the lines that can be picked", async () => {
    const onPick = vi.fn();
    await show({ onPick, canPick: ({ side, from }) => side === "new" && from > 40 });
    vi.spyOn(screen.getByRole("group"), "matches").mockReturnValue(true);
    press("ArrowDown");
    expect(picked()).toEqual(["new"]);
    press("Escape");
    press("c");
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe("the lines the patch leaves out", () => {
  it("open where they are asked for, from the file read once", async () => {
    const readFile = vi.fn(() => Promise.resolve(TEXT));
    await show({ readFile });
    fireEvent.click(screen.getByRole("button", { name: "Show 27 hidden lines" }));
    await waitFor(() => expect(drawn()).toContain("line 14"));
    expect(drawn()).toContain("line 40");
    expect(drawn()).not.toContain("line 1");
    fireEvent.click(screen.getByRole("button", { name: "Show 9 hidden lines" }));
    await waitFor(() => expect(drawn()).toContain("line 1"));
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("follow the last change too", async () => {
    await show({ readFile: () => Promise.resolve(TEXT) });
    fireEvent.click(screen.getByRole("button", { name: "Show what follows" }));
    await waitFor(() => expect(drawn().at(-1)).toBe("line 45"));
    expect(screen.queryByRole("button", { name: "Show what follows" })).toBeNull();
  });

  it("say why when they cannot be read", async () => {
    await show({ readFile: () => Promise.reject(new Error("GitHub is away")) });
    const row = screen.getByRole("button", { name: "Show 9 hidden lines" });
    fireEvent.click(row);
    expect((await screen.findByRole("alert")).textContent).toBe("GitHub is away");
    expect((row as HTMLButtonElement).disabled).toBe(false);
    within(document.body).getByText("Show what follows");
  });
});

it("loads each language it says it carries", async () => {
  for (const [name, load] of Object.entries(bundledLanguages)) {
    const names = (await load()).default.flatMap((one) => [one.name, ...(one.aliases ?? [])]);
    expect(names, name).toContain(name);
  }
});
