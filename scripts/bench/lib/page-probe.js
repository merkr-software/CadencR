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
  /** The two animation frames after a change: the first draws it, the second follows its display. */
  const frames = (report) => {
    const tMut = performance.now();
    let done = false;
    const finish = (t1, t2) => {
      if (done) return;
      done = true;
      report({ t_mut: epoch(tMut), t_raf1: t1 && epoch(t1), t_raf2: t2 && epoch(t2) });
    };
    requestAnimationFrame((t1) => requestAnimationFrame((t2) => finish(t1, t2)));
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
  const textNodes = (needle) => {
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.data.includes(needle)) found.push(node);
    }
    return found;
  };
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
  const textIn = (records, needle) => {
    for (const record of records) {
      if (record.type === "characterData" && record.target.data?.includes(needle))
        return record.target.parentElement;
      for (const node of record.addedNodes) {
        if (node.textContent?.includes(needle))
          return node.nodeType === 1 ? node : node.parentElement;
      }
    }
    return null;
  };
  const checkText = (records) => {
    const needle = state.watch.needle;
    const el = textIn(records, needle);
    if (!el || !h.visible(el)) return;
    state.watch = null;
    h.frames((t) => h.send({ kind: "text", needle, route: location.hash, ...t }));
  };
  return { checkReady, checkEcho, checkText };
}

/** The harness's entry points: arm a watch, wait for DOM quiet, test visibility. */
function __cbenchApi(h, state, checks) {
  window.__cbenchVisible = (needle) => h.textNodes(needle).some(h.nodeShown);
  /** Arms one watch: `{ kind: "ready" | "echo" | "text", ... }`. */
  window.__cbenchWatch = (spec) => {
    state.watch = { ...spec };
    if (spec.kind === "echo") state.watch.length = (h.composers()[0]?.textContent || "").length;
    if (spec.kind === "ready") checks.checkReady();
    if (spec.kind === "text" && window.__cbenchVisible(spec.needle)) {
      state.watch = null;
      h.frames((t) =>
        h.send({ kind: "text", needle: spec.needle, route: location.hash, already: true, ...t }),
      );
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
