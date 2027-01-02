import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { elementSource } from "./element-source";
import type { VueNode, VueProbe } from "./probe-schema";
import { inlineMap, loadedScripts, sourceMap } from "./test-scripts";
import { conversationFolder } from "./workspace-file";

const APP = `<script setup>
import Card from "./Card.vue";
</script>

<template>
  <h1 class="title">Hello</h1>
  <p v-if="ready">Ready</p>
  <p v-else>Waiting</p>
  <ul>
    <li v-for="fruit in fruits" :key="fruit">{{ fruit }}</li>
  </ul>
  <Card title="One" />
  <Card title="Two" />
  <span>{{ a }}</span>
  <span>{{ b }}</span>
  <div>
    <img v-if="!user" src="./placeholder.png" alt="Avatar" />
    <img v-else :src="user.avatar" alt="Avatar" />
  </div>
  <video src="/intro.mp4" />
  <video src="/outro.mp4" />
</template>
`;
const CARD = `<template>
  <section class="card"><h2>{{ title }}</h2></section>
</template>
`;

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "cadencr-vue-")));
  await mkdir(path.join(root, "src"));
  await writeFile(path.join(root, "src/App.vue"), APP);
  await writeFile(path.join(root, "src/Card.vue"), CARD);
});
afterEach(() => rm(root, { recursive: true, force: true }));

function node(
  tag: string,
  about: Partial<VueNode> & { attrs?: Record<string, string | null> } = {},
): VueNode {
  const { attrs = {}, ...rest } = about;
  return {
    tag,
    props: { complete: true, list: Object.entries(attrs) },
    content: rest.text === undefined ? "none" : "text",
    text: null,
    inherited: [],
    fixed: false,
    parent: null,
    ...rest,
  };
}
async function find(target: Partial<VueProbe> & { node: VueNode }) {
  const folder = await conversationFolder(root);
  if (!folder) throw new Error("no folder");
  const script = (name: string, content: string) =>
    `_sfc_main.__file = "${root}/src/${name}"${inlineMap(sourceMap(name, content, [[0, 0, 0, 0]]))}`;
  const positions = loadedScripts({
    "http://localhost:5173/src/App.vue": script("App.vue", APP),
    "http://localhost:5173/src/Card.vue": script("Card.vue", CARD),
  });
  const probe: VueProbe = {
    framework: "vue",
    name: "App",
    file: `${root}/src/App.vue`,
    owners: [],
    outer: false,
    ...target,
  };
  return elementSource({ positions, folder }, probe);
}
const lineOf = async (target: VueNode) => (await find({ node: target }))?.element?.line;

describe("vueSource", () => {
  it("finds the only tag that can have rendered the element", async () => {
    expect(await find({ node: node("h1", { attrs: { class: "title" }, text: "Hello" }) })).toEqual({
      framework: "vue",
      component: "App",
      element: { path: "src/App.vue", line: 6, column: 3 },
      primary: "element",
    });
    expect(await lineOf(node("p", { text: "Waiting" }))).toBe(8);
    const list = { ...node("ul", { content: "nodes" }), slots: [], slot: -1 };
    expect(await lineOf(node("li", { attrs: { key: "pear" }, text: "pear", parent: list }))).toBe(
      10,
    );
  });

  it("gives the file without a line when several tags fit", async () => {
    expect((await find({ node: node("span", { text: "same" }) }))?.element).toEqual({
      path: "src/App.vue",
      line: null,
      column: null,
    });
  });

  it("does not rule out a tag whose address the compiler rewrote", async () => {
    const around = { ...node("div", { content: "nodes" }), slots: ["e:img"], slot: 0 };
    const image = (src: string) =>
      node("img", { attrs: { src, alt: "Avatar", key: "0" }, parent: around });
    expect(await lineOf(image("/src/placeholder.png"))).toBeNull();
    const video = (src: string) => node("video", { attrs: { src } });
    expect(await lineOf(video("/base/outro.mp4"))).toBe(21);
  });

  it("gives the file without a line when none does", async () => {
    expect(await lineOf(node("h1", { attrs: { class: "other" }, text: "Hello" }))).toBeNull();
    expect(await lineOf(node("table"))).toBeNull();
  });

  it("tells apart two uses of a component by the props written there", async () => {
    const owner = (title: string) => ({
      file: `${root}/src/App.vue`,
      names: ["Card"],
      node: node("", { attrs: { title }, content: "other" }),
      given: true,
    });
    const card = {
      name: "Card",
      file: `${root}/src/Card.vue`,
      node: node("section", { attrs: { class: "card" }, content: "nodes" }),
      outer: true,
    };
    expect(await find({ ...card, owners: [owner("Two")] })).toEqual({
      framework: "vue",
      component: "Card",
      element: { path: "src/Card.vue", line: 2, column: 3 },
      usage: { path: "src/App.vue", line: 13, column: 3 },
      primary: "usage",
    });
    expect((await find({ ...card, owners: [owner("One")] }))?.usage?.line).toBe(12);
    // Published without its file name: a library, so only its use is shown.
    expect(await find({ ...card, file: null, owners: [owner("One")] })).toEqual({
      framework: "vue",
      component: "Card",
      usage: { path: "src/App.vue", line: 12, column: 3 },
      primary: "usage",
    });
  });

  it("gives nothing for a file outside the project", async () => {
    expect(await find({ file: "/etc/hosts", node: node("h1") })).toBeNull();
    expect(await find({ file: `${root}/../App.vue`, node: node("h1") })).toBeNull();
  });
});
