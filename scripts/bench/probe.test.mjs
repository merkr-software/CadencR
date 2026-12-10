// The DOM probe's text watch, run in a VM against a minimal fake DOM: what a
// streamed answer does to the page (new nodes, text growing in place, a block
// shown a frame later) and whether the watch reports it once, at the right frame.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const SOURCE = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "lib/page-probe.js"),
  "utf8",
);

class FakeText {
  constructor(data) {
    this.nodeType = 3;
    this.data = data;
    this.parentElement = null;
  }
  get textContent() {
    return this.data;
  }
  get isConnected() {
    return this.parentElement?.isConnected ?? false;
  }
}

class FakeElement {
  constructor(tag, children = []) {
    this.nodeType = 1;
    this.tag = tag;
    this.children = [];
    this.parentElement = null;
    this.shown = true;
    this.root = false;
    for (const child of children) this.append(child);
  }
  append(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  get textContent() {
    return this.children.map((child) => child.textContent).join("");
  }
  get isConnected() {
    return this.root || (this.parentElement?.isConnected ?? false);
  }
  closest(selector) {
    const tags = new Set(selector.split(","));
    for (let el = this; el; el = el.parentElement) if (tags.has(el.tag)) return el;
    return null;
  }
  getBoundingClientRect() {
    return this.shown
      ? { width: 100, height: 20, top: 10, bottom: 30, left: 0, right: 100 }
      : { width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 };
  }
  checkVisibility() {
    return this.shown;
  }
}

function* textsOf(node) {
  if (node.nodeType === 3) yield node;
  else for (const child of node.children) yield* textsOf(child);
}

/** Loads the probe in a VM; `mutate(records)` plays a DOM change, `frame()` runs one animation frame. */
function loadProbe(body) {
  const reports = [];
  let observer = null;
  let rafQueue = [];
  let now = 1_000;
  const context = {
    performance: { timeOrigin: 0, now: () => now },
    innerHeight: 800,
    innerWidth: 1200,
    location: { hash: "#/thread" },
    NodeFilter: { SHOW_TEXT: 4 },
    setTimeout: () => 0,
    addEventListener: () => {},
    requestAnimationFrame: (fn) => rafQueue.push(fn),
    __cbench: (payload) => reports.push(JSON.parse(payload)),
    MutationObserver: class {
      constructor(callback) {
        observer = callback;
      }
      observe() {}
    },
    document: {
      documentElement: {},
      body,
      addEventListener: () => {},
      querySelectorAll: () => [],
      createTreeWalker: (root) => {
        const texts = textsOf(root);
        return { nextNode: () => texts.next().value ?? null };
      },
    },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(SOURCE, context);
  const frame = () => {
    now += 16;
    const queue = rafQueue;
    rafQueue = [];
    for (const fn of queue) fn(now);
  };
  return {
    reports,
    context,
    frame,
    mutate: (records) => observer(records),
    queuedFrames: () => rafQueue.length,
    runAgain: () => vm.runInContext(SOURCE, context),
    watch: (needle) => context.__cbenchWatch({ kind: "text", needle }),
  };
}

const page = () => {
  const thread = new FakeElement("div");
  const body = new FakeElement("body", [thread]);
  body.root = true;
  return { body, thread };
};
const added = (target, node) => ({ type: "childList", target, addedNodes: [node] });
const paragraph = (...texts) =>
  new FakeElement(
    "p",
    texts.map((t) => new FakeText(t)),
  );

test("count: non-overlapping occurrences", () => {
  const { context } = loadProbe(page().body);
  assert.equal(context.__cbenchCount("unchanged. unchanged", "unchanged"), 2);
  assert.equal(context.__cbenchCount("aaaa", "aa"), 2);
  assert.equal(context.__cbenchCount("", "x"), 0);
});

test("text watch: a word already in the thread waits for its next occurrence", () => {
  const { body, thread } = page();
  thread.append(paragraph("the repository is unchanged."));
  const probe = loadProbe(body);
  probe.watch("unchanged");
  probe.frame();
  probe.frame();
  probe.frame();
  assert.equal(probe.reports.length, 0, "the old answer is not a new one");
  const next = thread.append(paragraph("again unchanged."));
  probe.mutate([added(thread, next)]);
  probe.frame();
  probe.frame();
  assert.equal(probe.reports.length, 1);
  assert.equal(probe.reports[0].needle, "unchanged");
  assert.equal(probe.reports[0].waited_frames, 0);
});

test("text watch: a word streamed in pieces across text nodes is found in its block", () => {
  const { body, thread } = page();
  const answer = thread.append(paragraph("LEDG"));
  const probe = loadProbe(body);
  probe.watch("LEDGERMARK");
  const rest = answer.append(new FakeText("ERMARK. Hi!"));
  probe.mutate([added(answer, rest)]);
  probe.frame();
  probe.frame();
  assert.equal(probe.reports.length, 1);
});

test("text watch: a block hidden at the change is reported on the frame it shows", () => {
  const { body, thread } = page();
  const probe = loadProbe(body);
  probe.watch("LEDGERMARK");
  const answer = paragraph("LEDGERMARK. Hi!");
  answer.shown = false;
  thread.append(answer);
  probe.mutate([added(thread, answer)]);
  probe.frame();
  probe.frame();
  assert.equal(probe.reports.length, 0, "not on screen yet");
  answer.shown = true;
  probe.frame(); // the frame that shows it: t_raf1
  assert.equal(probe.reports.length, 0, "reported after the frame that follows");
  probe.frame(); // t_raf2
  assert.equal(probe.reports.length, 1);
  const [report] = probe.reports;
  assert.equal(report.waited_frames, 2);
  assert.equal(report.t_raf2 - report.t_raf1, 16);
});

test("text watch: a block that changed back without the word is dropped", () => {
  const { body, thread } = page();
  const probe = loadProbe(body);
  probe.watch("LEDGERMARK");
  const answer = paragraph("LEDGERMARK");
  answer.shown = false;
  thread.append(answer);
  probe.mutate([added(thread, answer)]);
  answer.children[0].data = "replaced";
  answer.shown = true;
  probe.frame();
  probe.frame();
  assert.equal(probe.reports.length, 0);
});

test("text watch: text growing in place (characterData) is seen", () => {
  const { body, thread } = page();
  const answer = thread.append(paragraph("LEDGER"));
  const probe = loadProbe(body);
  probe.watch("LEDGERMARK");
  answer.children[0].data = "LEDGERMARK. Hi!";
  probe.mutate([{ type: "characterData", target: answer.children[0], addedNodes: [] }]);
  probe.frame();
  probe.frame();
  assert.equal(probe.reports.length, 1);
});

test("probe: the script can run twice in one page", () => {
  const probe = loadProbe(page().body);
  assert.doesNotThrow(() => probe.runAgain());
});

test("text watch: no frame is requested while nothing waits to be visible", () => {
  const { body, thread } = page();
  const probe = loadProbe(body);
  probe.watch("LEDGERMARK");
  assert.equal(probe.queuedFrames(), 0, "armed, idle");
  const other = thread.append(paragraph("Hi!"));
  probe.mutate([added(thread, other)]);
  assert.equal(probe.queuedFrames(), 0, "a change without the word");
  const answer = paragraph("LEDGERMARK");
  answer.shown = false;
  thread.append(answer);
  probe.mutate([added(thread, answer)]);
  assert.equal(probe.queuedFrames(), 1, "waiting for it to show");
  answer.children[0].data = "gone";
  probe.frame();
  assert.equal(probe.queuedFrames(), 0, "nothing left to wait for");
});

test("text watch: an old occurrence split across text nodes is in the baseline", () => {
  const { body, thread } = page();
  const old = thread.append(paragraph("the repository is un", "changed."));
  const probe = loadProbe(body);
  probe.watch("unchanged");
  const tail = old.append(new FakeText(" More text."));
  probe.mutate([added(old, tail)]);
  probe.frame();
  probe.frame();
  assert.equal(probe.reports.length, 0);
});

test("text watch: text added next to an old answer in the same container is not new", () => {
  const { body, thread } = page();
  thread.append(paragraph("the repository is unchanged."));
  const probe = loadProbe(body);
  probe.watch("unchanged");
  const note = thread.append(new FakeElement("span", [new FakeText("typing…")]));
  probe.mutate([added(thread, note)]);
  probe.frame();
  probe.frame();
  assert.equal(probe.reports.length, 0);
});

test("disarm: a timed-out watch's id leaves a later watch armed", () => {
  const { body, thread } = page();
  const probe = loadProbe(body);
  probe.context.__cbenchWatch({ kind: "text", needle: "old", id: 1 });
  probe.context.__cbenchWatch({ kind: "text", needle: "LEDGERMARK", id: 2 });
  probe.context.__cbenchDisarm(1);
  const answer = thread.append(paragraph("LEDGERMARK"));
  probe.mutate([added(thread, answer)]);
  probe.frame();
  probe.frame();
  assert.equal(probe.reports.length, 1);
  probe.context.__cbenchDisarm(2);
});
