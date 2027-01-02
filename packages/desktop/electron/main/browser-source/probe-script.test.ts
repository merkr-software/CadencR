// @vitest-environment happy-dom
import { act, createElement as h, Fragment, lazy, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseSourceProbe, type ReactProbe, type VueProbe } from "./probe-schema";
import { SOURCE_PROBE_SCRIPT } from "./probe-script";

function probe(element: Element | null): unknown {
  return (window.eval(SOURCE_PROBE_SCRIPT) as (element: Element | null) => unknown)(element);
}

describe("on a React page", () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  const Button = (props: { kind: string; children?: ReactNode }) =>
    h("button", { type: "button", className: props.kind }, props.children);
  const Card = (props: { children?: ReactNode }) =>
    h("section", null, h("h2", null, "Title"), h("div", null, props.children));
  const read = (selector: string): ReactProbe => {
    const result = parseSourceProbe(probe(host.querySelector(selector)));
    if (result?.framework !== "react") throw new Error("no React probe");
    return result;
  };

  it("tells what created an element, and which component uses it", () => {
    const App = () => h(Button, { kind: "primary" }, "Save");
    act(() => root.render(h(App)));
    const found = read("button");
    expect(found.host).toMatchObject({ name: "button" });
    expect(found.host.stack).toContain("probe-script.test.ts");
    expect(found.host.props.list).toContainEqual(["className", "primary"]);
    expect(found.owners.map(({ name }) => name)).toEqual(["Button", "App"]);
  });

  it("knows the element that stands for its component from one inside it", () => {
    const App = () => h(Card, null, "text");
    act(() => root.render(h(App)));
    expect(read("section").outer).toBe(true); // what Card returns
    expect(read("div").outer).toBe(true); // what holds Card's children
    expect(read("h2").outer).toBe(false);
  });

  it("follows the tag of the last render, not the one the page first showed", () => {
    const marked = (place: string, tag: string, props: object, ...children: ReactNode[]) => {
      const element = h(tag, props, ...children);
      Object.assign((element as unknown as { _debugStack: Error })._debugStack, { stack: place });
      return element;
    };
    const App = ({ editing }: { editing: boolean }) =>
      h(
        "main",
        null,
        editing
          ? marked("at save", "button", { className: "btn" }, "Save")
          : marked("at edit", "button", { className: "btn" }, "Edit"),
        [marked("at list", "i", { key: "a" }), marked("at list", "i", { key: "b" })],
      );
    for (const editing of [false, true, false, true]) {
      act(() => root.render(h(App, { editing })));
      expect(read("button").host).toMatchObject({
        stack: editing ? "at save" : "at edit",
        render: "last",
      });
    }
    expect(read("i").host).toMatchObject({ stack: "at list", render: "last" });
  });

  it("says when React only keeps the first tag of what a component returns", () => {
    const Page = ({ loading }: { loading: boolean }) =>
      loading ? h("div", { className: "page" }, "…") : h("div", { className: "page" }, "Ready");
    act(() => root.render(h(Page, { loading: true })));
    expect(read("div").host.render).toBe("last"); // shown once: there is no other
    act(() => root.render(h(Page, { loading: false })));
    expect(read("div").host.render).toBe("returned");
  });

  it("finds the elements a component only passes on", () => {
    const Through = (props: { children?: ReactNode; page?: ReactNode }) =>
      props.page ?? props.children;
    const App = () =>
      h("main", null, h(Through, null, h("b")), h(Through, { page: h("i", null, "text") }));
    act(() => root.render(h(App)));
    act(() => root.render(h(App)));
    expect(read("b").host.render).toBe("last");
    expect(read("i").host.render).toBe("last");
  });

  it("is not sure of a tag next to a child still to load", async () => {
    const other = h("p", { className: "lazy" }, "two");
    const Later = { ...lazy(() => Promise.resolve({ default: () => null })) };
    Object.assign(Later, { _init: () => other }); // an element sent by a server, once there
    const App = () =>
      h("main", null, h("p", { className: "here" }, "one"), Later as unknown as ReactNode);
    await act(async () => root.render(h(App)));
    await act(async () => root.render(h(App)));
    expect(read(".here").host.render).toBe("last");
    expect(read(".lazy").host.render).not.toBe("last");
  });

  it("does not give a component a name that reads as a plain tag", () => {
    const wrapper = () => h("b");
    act(() => root.render(h(wrapper)));
    expect(read("b").owners.map(({ name }) => name)).toEqual([""]);
  });

  it("tells the place of an element among those its component returns", () => {
    const Two = () => h(Fragment, null, h("b"), null, h("i"));
    act(() => root.render(h(Two)));
    expect(read("i").host.index).toBe(2);
  });

  it("reads the props of the last render", () => {
    act(() => root.render(h(Button, { kind: "one" }, "Save")));
    act(() => root.render(h(Button, { kind: "two" }, "Save")));
    act(() => root.render(h(Button, { kind: "three" }, "Save")));
    expect(read("button").host.props.list).toContainEqual(["className", "three"]);
  });
});

it("gives nothing for a production React element", () => {
  const element = document.createElement("p");
  Object.assign(element, { __reactFiber$x: { type: "p", memoizedProps: { children: "text" } } });
  expect(probe(element)).toBeNull();
});

it("gives nothing for a page without a framework, or a property that throws", () => {
  const element = document.createElement("p");
  expect(probe(element)).toBeNull();
  Object.defineProperty(element, "__reactFiber$x", {
    enumerable: true,
    get: () => {
      throw new Error("trap");
    },
  });
  expect(probe(element)).toBeNull();
});

describe("on a Vue page", () => {
  function mount(file: string | undefined): Element {
    const list = document.createElement("ul");
    const item = list.appendChild(document.createElement("li"));
    const app = { type: { __file: file, __name: "App" }, vnode: { ctx: null, props: null } };
    const itemNode = { type: "li", props: { class: "item" }, children: "pear", ctx: app, el: item };
    const listNode = { type: "ul", props: null, children: [itemNode], ctx: app, el: list };
    Object.assign(app, { subTree: listNode });
    Object.assign(list, { __vnode: listNode, __vueParentComponent: app });
    Object.assign(item, { __vnode: itemNode, __vueParentComponent: app });
    document.body.append(list);
    return item;
  }

  it("tells the file, and the element with the ones around it", () => {
    const found = parseSourceProbe(probe(mount("/app/src/App.vue"))) as VueProbe;
    expect(found).toMatchObject({ framework: "vue", name: "App", file: "/app/src/App.vue" });
    expect(found.node).toMatchObject({ tag: "li", text: "pear", content: "text" });
    expect(found.node.parent).toMatchObject({ tag: "ul", slots: ["e:li"], slot: 0, parent: null });
    expect(found.outer).toBe(false);
  });

  it("gives nothing for a production build, which names no file", () => {
    expect(probe(mount(undefined))).toBeNull();
  });
});

it("refuses what a page forges out of shape", () => {
  const props = { complete: true, list: [] };
  const node = { name: "p", source: null, stack: null, render: "last", index: 0, props };
  const valid = { framework: "react", host: node, owners: [], outer: false };
  expect(parseSourceProbe(valid)).not.toBeNull();
  for (const forged of [
    null,
    "text",
    { ...valid, framework: "svelte" },
    { ...valid, owners: Array.from({ length: 13 }, () => node) },
    { ...valid, host: { ...node, stack: "a".repeat(8001) } },
    { ...valid, host: { ...node, source: { file: "/a", line: -1, column: 0 } } },
    { ...valid, host: { ...node, props: { complete: true, list: [["a", { b: 1 }]] } } },
  ]) {
    expect(parseSourceProbe(forged)).toBeNull();
  }
});
