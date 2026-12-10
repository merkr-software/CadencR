// Injected into the measured renderer over CDP (never shipped with the app).
// It watches the DOM and reports, through the `__cbench` binding, the frames
// in which typed text or answer text appeared. Times are epoch ms from the
// page clock; the harness corrects them with a measured offset.
// Top-level `function` declarations only: the script may run twice in a page.

function __cbenchHelpers() {
  const PROBE = "ademarkqz";
  const PAIRS = [...PROBE].map((c, i) => c + PROBE[(i + 1) % PROBE.length]);
  const COMPOSER = '[data-prompt-editor-anchor] [contenteditable="true"]';
  const epoch = (t) => performance.timeOrigin + t;
  const send = (message) => {
    try {
      window.__cbench(JSON.stringify(message));
    } catch {
      // The binding is gone (navigation): the harness re-arms the watch.
    }
  };
  /**
   * The two animation frames after a change: the first draws it, the second
   * follows its display. Called from a frame callback (`frameTime`), that
   * frame is the first.
   */
  const frames = (report, frameTime = null) => {
    const tMut = performance.now();
    let done = false;
    const finish = (t1, t2) => {
      if (done) return;
      done = true;
      report({ t_mut: epoch(tMut), t_raf1: t1 && epoch(t1), t_raf2: t2 && epoch(t2) });
    };
    if (frameTime !== null) requestAnimationFrame((t2) => finish(frameTime, t2));
    else requestAnimationFrame((t1) => requestAnimationFrame((t2) => finish(t1, t2)));
    // A hidden page draws no frame: report the DOM time alone.
    setTimeout(() => finish(null, null), 500);
  };
  // On screen and not in a hidden pooled workspace (those keep their box under `visibility: hidden`).
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const inView =
      r.width > 0 &&
      r.height > 0 &&
      r.bottom > 0 &&
      r.top < innerHeight &&
      r.right > 0 &&
      r.left < innerWidth;
    if (!inView) return false;
    return (
      typeof el.checkVisibility !== "function" ||
      el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    );
  };
  const composers = () => [...document.querySelectorAll(COMPOSER)].filter(visible);
  const hasPair = (text) => PAIRS.some((pair) => text.includes(pair));
  /** Text nodes holding `needle`, in document order. */
  const textNodes = (needle) =>
    __cbenchTexts(document.body).filter((node) => node.data.includes(needle));
  const nodeShown = (node) =>
    node.isConnected && !!node.parentElement && visible(node.parentElement);
  return { epoch, send, frames, visible, composers, hasPair, textNodes, nodeShown };
}

/** The checks run on each DOM change for the armed watch in `state.watch`. */
function __cbenchChecks(h, state) {
  const checkReady = () => {
    const watch = state.watch;
    if (watch.notRoute && location.hash.startsWith(watch.notRoute)) return;
    const hit = h.composers().find((el) => h.hasPair(el.textContent || ""));
    if (!hit) return;
    const text = hit.textContent;
    const route = location.hash;
    state.watch = null;
    h.frames((t) => h.send({ kind: "ready", text, route, ...t }));
  };
  const checkEcho = () => {
    const el = h.composers()[0];
    const length = el ? (el.textContent || "").length : 0;
    if (length === state.watch.length) return;
    state.watch.length = length;
    h.frames((t) => h.send({ kind: "echo", length, ...t }));
  };
  // Visibility is checked in the next frame, not here: a layout forced after each commit would cost the timed frames.
  const checkText = (records) => {
    const watch = state.watch;
    watch.text.consider(records);
    __cbenchTextFrames(h, state, watch);
  };
  return { checkReady, checkEcho, checkText };
}

/** Sends the report of a text watch that found its new occurrence, and disarms it. */
function __cbenchReportText(h, state, watch, hit, frameTime = null) {
  if (state.watch !== watch) return;
  state.watch = null;
  const report = {
    kind: "text",
    needle: watch.needle,
    route: location.hash,
    waited_frames: hit.frames,
  };
  h.frames((t) => h.send({ ...report, ...t }), frameTime);
}

/** The block whose text holds `el`'s words (a word streamed in pieces spans several of its nodes). */
function __cbenchBlockOf(el) {
  return el.closest("p,li,pre,blockquote,h1,h2,h3,h4,h5,h6,td,th") ?? el;
}

/** Non-overlapping occurrences of `needle` in `text`. */
function __cbenchCount(text, needle) {
  let count = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length))
    count += 1;
  return count;
}

/** The text nodes under `root`. */
function __cbenchTexts(root) {
  const found = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node);
  return found;
}

/** The elements holding the text a batch of DOM records changed or added. */
function __cbenchChangedElements(records) {
  const elements = new Set();
  for (const record of records) {
    const nodes =
      record.type === "characterData"
        ? [record.target]
        : [...record.addedNodes].flatMap((node) =>
            node.nodeType === 1 ? __cbenchTexts(node) : [node],
          );
    for (const node of nodes) if (node.parentElement) elements.add(node.parentElement);
  }
  return elements;
}

/** Occurrences of `needle` per block at arm time, over every block of the page that holds it. */
function __cbenchBaseline(needle) {
  const blocks = new Set();
  for (const node of __cbenchTexts(document.body))
    if (node.parentElement) blocks.add(__cbenchBlockOf(node.parentElement));
  const baseline = new WeakMap();
  for (const block of blocks) {
    const count = __cbenchCount(block.textContent || "", needle);
    if (count) baseline.set(block, count);
  }
  return baseline;
}

/**
 * Finds a new occurrence of `needle` on screen. A block counts when it holds
 * more occurrences than when the watch was armed (an answer that repeats a
 * word already in the thread), looked up in its whole text. Text not visible
 * yet (laid out or revealed a frame later) stays pending and is checked again
 * on each frame. An old message mounted again as new elements would count as
 * new: the bench arms its watches in fresh threads.
 */
function __cbenchTextWatch(h, needle) {
  const baseline = __cbenchBaseline(needle);
  // Block with a new occurrence → the changed element shown for it, and the frames it has waited.
  const pending = new Map();
  const isNew = (block) =>
    __cbenchCount(block.textContent || "", needle) > (baseline.get(block) ?? 0);
  return {
    consider(records) {
      const seen = new Set();
      for (const el of __cbenchChangedElements(records)) {
        const block = __cbenchBlockOf(el);
        if (seen.has(block) || pending.has(block)) continue;
        seen.add(block);
        if (isNew(block)) pending.set(block, { el, frames: 0 });
      }
    },
    /** The first pending block still new, with its element visible, as `{ frames }`; null if none. */
    check() {
      for (const [block, entry] of pending) {
        if (!block.isConnected || !isNew(block)) pending.delete(block);
        else if (h.visible(entry.el.isConnected ? entry.el : block))
          return { frames: entry.frames };
      }
      return null;
    },
    /** A frame: the first pending block now visible, else every pending block ages one frame. */
    frame() {
      const hit = this.check();
      if (!hit) for (const entry of pending.values()) entry.frames += 1;
      return hit;
    },
    get waiting() {
      return pending.size > 0;
    },
  };
}

/** Re-checks the text watch on each frame while some new text waits to be visible; idle otherwise. */
function __cbenchTextFrames(h, state, watch) {
  if (watch.looping || !watch.text.waiting) return;
  watch.looping = true;
  const tick = (frameTime) => {
    if (state.watch !== watch) return;
    const hit = watch.text.frame();
    if (hit) __cbenchReportText(h, state, watch, hit, frameTime);
    else if (watch.text.waiting) requestAnimationFrame(tick);
    else watch.looping = false;
  };
  requestAnimationFrame(tick);
}

/** The harness's entry points: arm a watch, wait for DOM quiet, test visibility. */
function __cbenchApi(h, state, checks) {
  window.__cbenchVisible = (needle) => h.textNodes(needle).some(h.nodeShown);
  /** Arms one watch: `{ kind: "ready" | "echo" | "text", ... }`. */
  /** Disarms the watch armed with `id` (a later watch stays armed). */
  window.__cbenchDisarm = (id) => {
    if (state.watch && state.watch.id === id) state.watch = null;
    return true;
  };
  window.__cbenchWatch = (spec) => {
    state.watch = { ...spec };
    if (spec.kind === "echo") state.watch.length = (h.composers()[0]?.textContent || "").length;
    if (spec.kind === "ready") checks.checkReady();
    if (spec.kind === "text") {
      state.watch.text = __cbenchTextWatch(h, spec.needle);
    }
    return true;
  };
  /**
   * Resolves with the epoch time of the frame after the one in which `needle`
   * is first visible, or null after `capMs`. Armed before the action: a
   * conversation kept mounted but hidden is shown by a style change, which
   * the DOM watch above does not see. The text nodes are looked up when armed,
   * so the frames of a thread already mounted pay a visibility check only; while
   * none is connected (a thread not mounted yet), each frame walks the document.
   */
  window.__cbenchShownAt = (needle, capMs) =>
    new Promise((resolve) => {
      const started = performance.now();
      let nodes = h.textNodes(needle);
      const frame = (t) => {
        if (t - started > capMs) return resolve(null);
        if (!nodes.some((node) => node.isConnected)) nodes = h.textNodes(needle);
        if (nodes.some(h.nodeShown)) requestAnimationFrame((next) => resolve(h.epoch(next)));
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  /** Resolves when the DOM has been quiet for `quietMs`; returns the last change time. */
  window.__cbenchSettled = (quietMs, capMs) =>
    new Promise((resolve) => {
      const started = performance.now();
      const tick = () => {
        const now = performance.now();
        const quiet = now - state.lastActivity >= quietMs;
        if (quiet || now - started >= capMs)
          resolve({ last_activity: h.epoch(state.lastActivity), settled: quiet });
        else setTimeout(tick, 50);
      };
      tick();
    });
}

(() => {
  if (window.__cbenchInstalled) return;
  window.__cbenchInstalled = true;
  const h = __cbenchHelpers();
  const state = { watch: null, lastActivity: 0 };
  const checks = __cbenchChecks(h, state);
  const observer = new MutationObserver((records) => {
    state.lastActivity = performance.now();
    const kind = state.watch?.kind;
    if (kind === "ready") checks.checkReady();
    else if (kind === "echo") checks.checkEcho();
    else if (kind === "text") checks.checkText(records);
  });
  const start = () =>
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  if (document.documentElement) start();
  else document.addEventListener("readystatechange", start, { once: true });
  addEventListener("scroll", () => (state.lastActivity = performance.now()), true);
  __cbenchApi(h, state, checks);
})();
