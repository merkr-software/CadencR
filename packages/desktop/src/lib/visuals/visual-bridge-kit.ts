/**
 * The kit's behaviour inside the frame, as ES5 source text spliced into the
 * bridge's scope (`visual-bridge.ts`): it may use the bridge's `icons` table,
 * `fail`, `hasOwn`, `SVG_NS` and `setAttributes`. Nothing here throws on a
 * missing or malformed element.
 */

/**
 * `icon(name)`: a fresh Lucide `<svg>` (1em, `currentColor`) or `null` for a
 * name the document does not carry. `<i data-icon="name">` elements are drawn
 * at boot and whenever one is added or renamed later; a name the document
 * does not carry is reported once, as a visual error.
 */
export const KIT_ICONS_SCRIPT = `
  var HTML_NS = "http://www.w3.org/1999/xhtml";
  var ICON_ATTRIBUTES = {
    width: "1em", height: "1em", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round",
    "aria-hidden": "true", focusable: "false"
  };
  var unknownIcons = {};
  function icon(name) {
    var shapes = hasOwn.call(icons, name) ? icons[name] : null;
    if (!shapes) return null;
    var svg = document.createElementNS(SVG_NS, "svg");
    setAttributes(svg, ICON_ATTRIBUTES);
    for (var i = 0; i < shapes.length; i++) {
      var shape = document.createElementNS(SVG_NS, shapes[i][0]);
      setAttributes(shape, shapes[i][1]);
      svg.appendChild(shape);
    }
    return svg;
  }
  function drawIcon(element) {
    if (element.namespaceURI !== HTML_NS) return;
    var name = element.getAttribute("data-icon");
    if (name === null || element.getAttribute("data-icon-drawn") === name) return;
    var svg = icon(name);
    if (!svg) {
      if (!hasOwn.call(unknownIcons, name)) {
        unknownIcons[name] = true;
        fail("Unknown icon " + JSON.stringify(name));
      }
      return;
    }
    while (element.firstChild) element.removeChild(element.firstChild);
    element.appendChild(svg);
    element.setAttribute("data-icon-drawn", name);
    if (!element.hasAttribute("aria-label")) element.setAttribute("aria-hidden", "true");
  }
  function drawIcons(root) {
    if (root.nodeType !== 1 && root.nodeType !== 9) return;
    if (root.nodeType === 1 && root.hasAttribute("data-icon")) drawIcon(root);
    var found = root.querySelectorAll("[data-icon]");
    for (var i = 0; i < found.length; i++) drawIcon(found[i]);
  }
  function watchIcons() {
    drawIcons(document);
    // Only a document carrying icons pays for watching its mutations.
    if (!window.MutationObserver || Object.keys(icons).length === 0) return;
    new MutationObserver(function (records) {
      for (var r = 0; r < records.length; r++) {
        var record = records[r];
        if (record.type === "attributes") drawIcon(record.target);
        for (var n = 0; n < record.addedNodes.length; n++) drawIcons(record.addedNodes[n]);
      }
    }).observe(document.documentElement, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["data-icon"]
    });
  }
`;

/**
 * `.tabs`: the buttons of a container's own `.tab-list` (not a nested one's)
 * show the `[data-panel]` of the same name and hide the others. The first
 * `.active` button (else the first) wins at boot.
 */
export const KIT_TABS_SCRIPT = `
  function tabParts(container) {
    var parts = { buttons: [], panels: [] };
    var found = container.querySelectorAll("[data-tab], [data-panel]");
    for (var i = 0; i < found.length; i++) {
      var element = found[i];
      if (element.parentElement.closest(".tabs") !== container) continue;
      if (element.hasAttribute("data-tab") && element.parentElement.classList.contains("tab-list")) {
        parts.buttons.push(element);
      } else if (element.hasAttribute("data-panel")) {
        parts.panels.push(element);
      }
    }
    return parts;
  }
  function selectTab(container, key) {
    var parts = tabParts(container);
    for (var b = 0; b < parts.buttons.length; b++) {
      var button = parts.buttons[b], active = button.getAttribute("data-tab") === key;
      button.classList.toggle("active", active);
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", active ? "true" : "false");
      button.tabIndex = active ? 0 : -1;
      if (button.parentElement) button.parentElement.setAttribute("role", "tablist");
    }
    for (var p = 0; p < parts.panels.length; p++) {
      var panel = parts.panels[p];
      panel.setAttribute("role", "tabpanel");
      panel.hidden = panel.getAttribute("data-panel") !== key;
    }
  }
  function wireTabs() {
    var containers = document.querySelectorAll(".tabs");
    for (var i = 0; i < containers.length; i++) {
      var buttons = tabParts(containers[i]).buttons, initial = buttons[0];
      for (var b = 0; b < buttons.length; b++) {
        if (buttons[b].classList.contains("active")) { initial = buttons[b]; break; }
      }
      if (initial) selectTab(containers[i], initial.getAttribute("data-tab"));
    }
  }
  function tabButton(target) {
    var button = target && target.closest ? target.closest(".tab-list > [data-tab]") : null;
    var container = button && button.parentElement.closest(".tabs");
    return container ? { button: button, container: container } : null;
  }
  document.addEventListener("click", function (event) {
    var hit = tabButton(event.target);
    if (hit) selectTab(hit.container, hit.button.getAttribute("data-tab"));
  });
  document.addEventListener("keydown", function (event) {
    var step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    var hit = step === 0 ? null : tabButton(event.target);
    if (!hit) return;
    var buttons = tabParts(hit.container).buttons;
    var next = buttons[(buttons.indexOf(hit.button) + step + buttons.length) % buttons.length];
    event.preventDefault();
    selectTab(hit.container, next.getAttribute("data-tab"));
    next.focus();
  });
`;

/**
 * `[data-count]`: the first number of the element's text counts up from 0,
 * keeping its prefix, suffix, grouping and decimals ("+76,1k", "1 284",
 * "96.4 %", "$1,284.50"). The text ends exactly as written.
 */
export const KIT_COUNT_SCRIPT = String.raw`
  var COUNT_PATTERN = /(\d+)((?:[,.'   ]\d{3}(?!\d))*)(?:([.,])(\d+))?/;
  var COUNT_MS = 600;
  function countFormat(text) {
    var match = COUNT_PATTERN.exec(text);
    if (!match) return null;
    var head = match[1], groups = match[2] || "", point = match[3] || "", decimals = match[4] || "";
    // "0.125" is a fraction, not a grouped thousand.
    if (!point && head === "0" && groups.length === 4) {
      point = groups.charAt(0);
      decimals = groups.slice(1);
      groups = "";
    }
    var value = Number(head + groups.replace(/\D/g, "") + (decimals ? "." + decimals : ""));
    if (!(value > 0) || !isFinite(value)) return null;
    return {
      before: text.slice(0, match.index),
      after: text.slice(match.index + match[0].length),
      value: value,
      decimals: decimals.length,
      point: point || ".",
      group: groups ? groups.charAt(0) : ""
    };
  }
  function formatCount(format, value) {
    var parts = value.toFixed(format.decimals).split(".");
    var whole = format.group ? parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, format.group) : parts[0];
    return format.before + whole + (parts[1] ? format.point + parts[1] : "") + format.after;
  }
  function countUp(element) {
    var walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, null);
    var node = walker.nextNode();
    while (node && !/\d/.test(node.nodeValue)) node = walker.nextNode();
    var text = node ? node.nodeValue : "", format = countFormat(text);
    if (!format) return;
    var start = null;
    function frame(now) {
      if (start === null) start = now;
      var progress = Math.min(1, (now - start) / COUNT_MS);
      node.nodeValue = progress >= 1
        ? text
        : formatCount(format, format.value * (1 - Math.pow(1 - progress, 3)));
      if (progress < 1) requestAnimationFrame(frame);
    }
    node.nodeValue = formatCount(format, 0);
    requestAnimationFrame(frame);
  }
  // Animations off in the app, or a remount (visual-document.ts), count as reduced motion.
  function reducedMotion() {
    if (document.documentElement.getAttribute("data-animations") === "off") return true;
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }
  function countAll() {
    if (reducedMotion()) return;
    var elements = document.querySelectorAll("[data-count]");
    for (var i = 0; i < elements.length; i++) countUp(elements[i]);
  }
`;
