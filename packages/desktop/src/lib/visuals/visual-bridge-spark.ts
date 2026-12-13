/**
 * `cadencr.spark(element, values, options?)` as ES5 source text spliced into
 * the bridge's scope (`visual-bridge.ts`; uses its `tones`, `fail`, `hasOwn`,
 * `SVG_NS` and `setAttributes`). Draws an inline SVG sparkline across the
 * element's width — `kind` "line" (default), "area" or "bar", `tone` a kit
 * tone or a CSS variable name, `height` in pixels (28) — marks the last
 * value, and redraws when the element's width changes. A series longer than
 * twice the width in pixels is drawn from each pixel's low and high, so a
 * huge one stays a small path. Returns the `<svg>`, or `null` (reported)
 * when the element does not exist.
 */
export const KIT_SPARK_SCRIPT = `
  var SPARK_HEIGHT = 28, SPARK_PAD = 3;
  // Spliced into a style attribute: a variable name only (the diagram's rule).
  var SPARK_VARIABLE = /^--[\\w-]+$/;
  function sparkColor(tone) {
    if (typeof tone === "string" && SPARK_VARIABLE.test(tone)) return "var(" + tone + ")";
    if (typeof tone === "string" && hasOwn.call(tones, tone)) return "var(" + tones[tone] + ")";
    return "var(--primary)";
  }
  function sparkShape(svg, tag, attributes) {
    var shape = document.createElementNS(SVG_NS, tag);
    setAttributes(shape, attributes);
    svg.appendChild(shape);
    return shape;
  }
  // A loop, not Math.min.apply: that overflows the call stack on a long series.
  function sparkExtent(values) {
    var min = values[0], max = values[0];
    for (var i = 1; i < values.length; i++) {
      if (values[i] < min) min = values[i];
      if (values[i] > max) max = values[i];
    }
    return { min: min, max: max };
  }
  // Each one-pixel slice keeps its low and high, in order; the series keeps its last value.
  function sparkSample(values, width) {
    var slices = Math.max(1, Math.floor(width));
    if (values.length <= 2 * slices) return values;
    var out = [];
    for (var s = 0; s < slices; s++) {
      var from = Math.floor(s * values.length / slices), to = Math.floor((s + 1) * values.length / slices);
      var low = from, high = from;
      for (var i = from + 1; i < to; i++) {
        if (values[i] < values[low]) low = i;
        if (values[i] > values[high]) high = i;
      }
      out.push(values[Math.min(low, high)]);
      if (low !== high) out.push(values[Math.max(low, high)]);
    }
    if (out[out.length - 1] !== values[values.length - 1]) out.push(values[values.length - 1]);
    return out;
  }
  function sparkBars(svg, values, box, color) {
    var extent = sparkExtent(values), min = Math.min(0, extent.min), max = Math.max(0, extent.max);
    var span = max - min || 1, slot = box.width / values.length, gap = Math.min(2, slot * 0.25);
    var y = function (v) { return SPARK_PAD + (1 - (v - min) / span) * (box.height - 2 * SPARK_PAD); };
    for (var i = 0; i < values.length; i++) {
      var top = Math.min(y(values[i]), y(0)), size = Math.max(1, Math.abs(y(values[i]) - y(0)));
      sparkShape(svg, "rect", {
        x: i * slot + gap / 2, y: top, width: Math.max(1, slot - gap), height: size, rx: 1,
        style: "fill: " + color + "; opacity: " + (i === values.length - 1 ? 1 : 0.45)
      });
    }
  }
  function sparkLine(svg, values, box, color, area) {
    var extent = sparkExtent(values), min = extent.min, span = extent.max - min;
    var x = function (i) {
      return values.length === 1 ? box.width - SPARK_PAD
        : SPARK_PAD + i * (box.width - 2 * SPARK_PAD) / (values.length - 1);
    };
    var y = function (v) {
      return span === 0 ? box.height / 2 : SPARK_PAD + (1 - (v - min) / span) * (box.height - 2 * SPARK_PAD);
    };
    var d = "";
    for (var i = 0; i < values.length; i++) d += (i ? "L" : "M") + x(i).toFixed(1) + "," + y(values[i]).toFixed(1);
    if (area && values.length > 1) {
      sparkShape(svg, "path", {
        d: d + "L" + x(values.length - 1).toFixed(1) + "," + box.height + "L" + x(0).toFixed(1) + "," + box.height + "Z",
        style: "fill: " + color + "; fill-opacity: 0.14; stroke: none"
      });
    }
    sparkShape(svg, "path", {
      d: d, "vector-effect": "non-scaling-stroke",
      style: "fill: none; stroke: " + color + "; stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round"
    });
    var last = values.length - 1;
    sparkShape(svg, "circle", { cx: x(last), cy: y(values[last]), r: 2.5, style: "fill: " + color });
  }
  function drawSpark(element) {
    var state = element.__cadencrSpark, options = state.options;
    var style = getComputedStyle(element);
    var box = {
      width: element.clientWidth - parseFloat(style.paddingLeft || "0") - parseFloat(style.paddingRight || "0"),
      height: options.height > 0 ? Number(options.height) : SPARK_HEIGHT
    };
    var svg = document.createElementNS(SVG_NS, "svg");
    setAttributes(svg, {
      width: "100%", height: box.height, preserveAspectRatio: "none", "aria-hidden": "true",
      viewBox: "0 0 " + Math.max(1, box.width) + " " + box.height, style: "display: block; overflow: visible"
    });
    while (element.firstChild) element.removeChild(element.firstChild);
    element.appendChild(svg);
    if (box.width <= 0 || state.values.length === 0) return svg;
    var color = sparkColor(options.tone), values = sparkSample(state.values, box.width);
    if (options.kind === "bar") sparkBars(svg, values, box, color);
    else sparkLine(svg, values, box, color, options.kind === "area");
    return svg;
  }
  function spark(target, values, options) {
    var element = typeof target === "string" ? document.querySelector(target) : target;
    if (!element || element.nodeType !== 1) {
      fail("cadencr.spark: no element " + String(target));
      return null;
    }
    var data = [];
    var list = values && typeof values.length === "number" ? values : [];
    for (var i = 0; i < list.length; i++) {
      var raw = list[i], value = Number(raw);
      var numeric = typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "");
      if (numeric && isFinite(value)) data.push(value);
    }
    element.__cadencrSpark = { values: data, options: options || {} };
    if (getComputedStyle(element).display === "inline") element.style.display = "block";
    if (!element.__cadencrSparkObserved && window.ResizeObserver) {
      element.__cadencrSparkObserved = true;
      var lastWidth = element.clientWidth;
      new ResizeObserver(function () {
        if (element.clientWidth === lastWidth) return;
        lastWidth = element.clientWidth;
        drawSpark(element);
      }).observe(element);
    }
    return drawSpark(element);
  }
`;
