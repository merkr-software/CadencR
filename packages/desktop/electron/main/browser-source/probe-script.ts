import { REACT_PROBE_SCRIPT } from "./probe-react-script";
import { VUE_PROBE_SCRIPT } from "./probe-vue-script";

/**
 * Reads what React and Vue leave on a DOM element in development: where it was
 * created and by which component. Runs in the page's own world, the only one
 * that sees these properties, so everything it returns is page-supplied data:
 * `probe-schema.ts` checks its shape and nothing here is trusted as a path.
 *
 * Evaluates to `(element) => probe | null`. `String.raw`: no backtick in the
 * scripts, and a dollar-brace only to assemble them.
 */
export const SOURCE_PROBE_SCRIPT = String.raw`((el) => {
  const MAX_OWNERS = 12, MAX_PROPS = 60, MAX_VALUE = 200;
  const clip = (value, max) => String(value).slice(0, max);
  const propsOf = (props) => {
    const names = props && typeof props === 'object' ? Object.keys(props) : [];
    return {
      complete: names.length <= MAX_PROPS,
      list: names.slice(0, MAX_PROPS).map((name) => {
        const value = props[name];
        return [clip(name, 200), typeof value === 'string' && value.length <= MAX_VALUE ? value : null];
      }),
    };
  };
${REACT_PROBE_SCRIPT}
${VUE_PROBE_SCRIPT}
  try {
    const key = Object.keys(el).find((name) => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'));
    if (key && el[key]) return reactProbe(el[key]);
    return vueProbe(el);
  } catch {
    // A framework version laid out differently: the element simply has no source.
    return null;
  }
})`;
