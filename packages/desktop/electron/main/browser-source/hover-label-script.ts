import type { SourceHover } from "./probe-schema";

/**
 * The file name shown next to the hovered element. It is drawn from an isolated
 * world, in a closed shadow root whose host is always there and never changes.
 * The page cannot tell that a label is shown, hence which files exist on this
 * machine: the frame keeps the label's size from the host, which the page can
 * restyle, and `inert` keeps its text from the page's own search.
 */
export function armHoverLabelScript(): string {
  return `(() => {
    globalThis.__cadencrHoverLabel?.remove();
    const host = document.createElement('div');
    host.style.cssText = 'all:initial!important;position:fixed!important;left:0!important;top:0!important;width:0!important;height:0!important;z-index:2147483647!important;pointer-events:none!important';
    const label = document.createElement('div');
    label.style.cssText = 'position:fixed;display:none;box-sizing:border-box;max-width:min(480px,calc(100vw - 8px));padding:3px 7px;border-radius:5px;background:#282a36;color:#f8f8f2;border:1px solid #bd93f9;font:500 11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.35)';
    const frame = document.createElement('div');
    frame.inert = true;
    frame.style.cssText = 'position:fixed;inset:0;overflow:hidden;contain:strict;pointer-events:none';
    frame.appendChild(label);
    host.attachShadow({ mode: 'closed' }).appendChild(frame);
    (document.body || document.documentElement).appendChild(host);
    let target = null, point = null, moves = 0;
    const hide = () => { label.style.display = 'none'; };
    const move = (event) => {
      point = { x: event.clientX, y: event.clientY };
      if (event.target !== target) { target = event.target; moves++; hide(); }
    };
    const leave = (event) => { if (!event.relatedTarget) hide(); };
    const listeners = [['mousemove', move], ['scroll', hide], ['click', hide], ['mouseout', leave]];
    for (const [name, listener] of listeners) window.addEventListener(name, listener, true);
    globalThis.__cadencrHoverLabel = {
      moves: () => moves,
      show(text, rect, at) {
        if (at !== moves || !point || point.x < rect.x || point.x > rect.x + rect.width || point.y < rect.y || point.y > rect.y + rect.height) return;
        label.textContent = text;
        label.style.display = 'block';
        const size = label.getBoundingClientRect();
        const above = rect.y - size.height - 4, below = rect.y + rect.height + 4;
        const top = above >= 4 ? above : below + size.height <= innerHeight - 4 ? below : Math.max(4, rect.y + 4);
        label.style.top = top + 'px';
        label.style.left = Math.max(4, Math.min(rect.x, innerWidth - size.width - 4)) + 'px';
      },
      remove() {
        for (const [name, listener] of listeners) window.removeEventListener(name, listener, true);
        host.remove();
        delete globalThis.__cadencrHoverLabel;
      },
    };
  })()`;
}

/** How many times the pointer changed element, for `showHoverLabelScript`. */
export function hoverMovesScript(): string {
  return "globalThis.__cadencrHoverLabel?.moves()";
}

/** Shows nothing when the pointer changed element after `moves` was read. */
export function showHoverLabelScript(
  text: string,
  rect: SourceHover["rect"],
  moves: unknown,
): string {
  const args = [text, rect, moves].map((value) => JSON.stringify(value)).join(", ");
  return `globalThis.__cadencrHoverLabel?.show(${args})`;
}

export function removeHoverLabelScript(): string {
  return "globalThis.__cadencrHoverLabel?.remove()";
}
