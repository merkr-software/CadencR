// Keystrokes for the timed tests. `os`: real key events posted to the bench
// app's pid while it is frontmost (ADEMark's way). `cdp`: DevTools input into
// the renderer, used when the screen is locked or the app cannot come to the
// front; every result records which one timed it.
import { cdpPress } from "./cadencr.mjs";
import { nowMs } from "./cdp.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const PROBE = "ademarkqz";

/** `os` when the screen is unlocked and the app is in front after an activate, else `cdp`. */
export async function chooseInput(native, pid) {
  const permissions = await native.call("permissions");
  if (permissions.locked) return { mode: "cdp", why: "screen locked" };
  if (!permissions.accessibility) return { mode: "cdp", why: "no Accessibility permission" };
  await native.call("activate", { pid });
  await sleep(300);
  const front = await native.call("frontmost");
  return front.pid === pid
    ? { mode: "os", why: null }
    : { mode: "cdp", why: `pid ${front.pid} stays in front` };
}

/**
 * `press(combo)` → host time of the key; `probe({ intervalMs, max, onKey })`
 * types PROBE in a loop (±20 % jitter) and returns `stop()`. `page` may be
 * attached later (`setPage`) for a launch that starts typing before CDP.
 */
export function makeInput({ mode, native, pid, page = null }) {
  let target = page;
  const press = async (combo) => {
    if (mode === "os") {
      const sent = await native.call("keys", { pid, combo });
      if (!sent.posted) throw new Error(`the bench app was not in front for ${combo}`);
      return sent.t;
    }
    return cdpPress(target, combo);
  };
  const probe = ({ intervalMs, max, onKey }) => {
    if (mode === "os") {
      return native.probe(
        { pid, text: PROBE, interval_ms: intervalMs, jitter: 0.2, max },
        (event) => {
          if (event.event === "probe")
            onKey({ k: event.k, ch: event.ch, t: event.t, posted: event.posted });
        },
      );
    }
    let stopped = false;
    (async () => {
      for (let k = 0; k < max && !stopped; k += 1) {
        const ch = PROBE[k % PROBE.length];
        let t = null;
        let error = target ? null : "no page attached yet";
        if (target) {
          t = nowMs();
          // A failed key is reported with its reason and counted as not posted.
          await target.send("Input.insertText", { text: ch }).catch((failure) => {
            t = null;
            error = failure.message;
          });
        }
        onKey({ k, ch, t, posted: t !== null, error });
        await sleep(intervalMs * (0.8 + Math.random() * 0.4));
      }
    })();
    return async () => {
      stopped = true;
    };
  };
  return { mode, press, probe, setPage: (next) => (target = next) };
}
