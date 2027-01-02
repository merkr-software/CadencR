/** `(fiber) => probe`, for the page: see `probe-script.ts`. */
export const REACT_PROBE_SCRIPT = String.raw`
  const reactProbe = (fiber) => {
    const same = (a, b) => a === b || (a.alternate != null && a.alternate === b);
    // The element keeps the fiber it was mounted with, which may be the stale
    // half of the pair: follow the tree down from the root to the live one.
    const path = [];
    for (let f = fiber; f && path.length < 5000; f = f.return) path.unshift(f);
    const live = [];
    let at = path[0] && path[0].stateNode && path[0].stateNode.current;
    for (let i = 0; at && i < path.length; i++) {
      if (i > 0) {
        at = at.child;
        while (at && !same(at, path[i])) at = at.sibling;
        if (!at) break;
      }
      live.push(at);
    }
    const chain = live.length === path.length ? live : path;
    const host = chain[chain.length - 1];
    const liveOf = (f) => chain.find((candidate) => same(candidate, f)) || f;
    const nameOf = (type) => {
      if (typeof type === 'string') return clip(type, 100);
      const inner = type && (type.displayName || type.name || (type.render && type.render.name) || (type.type && type.type.name));
      // Without a capital it would read as a plain tag.
      return typeof inner === 'string' && !/^[a-z]/.test(inner) ? clip(inner, 100) : '';
    };
    // React keeps the stack of the element a fiber was mounted for, and reuses
    // the fiber when another tag takes its place. Only the element of the last
    // render tells where that one is written: the parent's props hold it,
    // unless the parent is a component that made it, whose result React does
    // not keep.
    const lastRender = (f) => {
      const first = f._debugStack;
      if (!first || f.alternate == null) return { stack: first, render: 'last' };
      const at = chain.indexOf(f);
      const parent = at > 0 ? chain[at - 1] : null;
      if (!parent) return { stack: first, render: 'first' };
      const isComponent = [0, 1, 11, 14, 15].includes(parent.tag);
      const props = parent.tag === 3 ? parent.memoizedState && parent.memoizedState.element : parent.memoizedProps;
      const isHeld = Array.isArray(props) || (props && props.$$typeof);
      const queue = isHeld ? [props] : !props ? [] : isComponent ? Object.values(props) : [props.children];
      const alike = [];
      // A child still to load or to unfold can be the element too.
      let unsure = false;
      for (let i = 0; i < queue.length; i++) {
        if (i >= 20000) { unsure = true; break; }
        const child = queue[i];
        if (Array.isArray(child)) {
          for (let j = 0; j < child.length && queue.length <= 20000; j++) queue.push(child[j]);
          continue;
        }
        if (!child || typeof child !== 'object' || child.$$typeof === Symbol.for('react.portal')) continue;
        if (!('props' in child)) { unsure = true; continue; }
        if (child.props === f.memoizedProps) return { stack: child._debugStack, render: 'last' };
        if (child.type === f.elementType && child.key === f.key) alike.push(child);
      }
      if (isComponent) return { stack: first, render: 'returned' };
      return alike.length === 1 && !unsure ? { stack: alike[0]._debugStack, render: 'last' } : { stack: first, render: 'first' };
    };
    const describe = (f) => {
      const source = f._debugSource;
      const last = lastRender(f);
      const stack = last.stack && last.stack.stack;
      return {
        name: nameOf(f.type),
        source: source ? { file: clip(source.fileName, 4096), line: Number(source.lineNumber) || 0, column: Number(source.columnNumber) || 0 } : null,
        stack: typeof stack === 'string' ? clip(stack, 8000) : null,
        render: last.render,
        index: f.index || 0,
        props: propsOf(f.memoizedProps),
      };
    };
    const owners = [];
    let owner = host._debugOwner;
    while (owner && owners.length < MAX_OWNERS) {
      if (typeof owner.tag === 'number') {
        const f = liveOf(owner);
        owners.push(describe(f));
        owner = f._debugOwner;
      } else {
        // A server component: a plain record sent with the server's payload.
        const stack = owner.debugStack && owner.debugStack.stack;
        owners.push({ name: clip(owner.name || '', 100), source: null, stack: typeof stack === 'string' ? clip(stack, 8000) : null, render: 'last', index: 0, props: propsOf(owner.props) });
        owner = owner.owner;
      }
    }
    const creator = host._debugOwner;
    let root = false;
    if (creator && typeof creator.tag === 'number') {
      for (let i = chain.length - 2; i >= 0 && typeof chain[i].type !== 'string'; i--) {
        if (same(chain[i], creator)) { root = true; break; }
      }
    } else if (creator && Array.isArray(host._debugInfo)) {
      root = host._debugInfo.includes(creator);
    }
    const given = creator && (typeof creator.tag === 'number' ? liveOf(creator).memoizedProps : creator.props);
    const content = host.memoizedProps && host.memoizedProps.children;
    const forwards = content != null && !!given && content === given.children;
    const described = describe(host);
    // Production builds keep none of this.
    if (!described.source && !described.stack && owners.length === 0) return null;
    return { framework: 'react', host: described, owners, outer: root || forwards };
  };
`;
