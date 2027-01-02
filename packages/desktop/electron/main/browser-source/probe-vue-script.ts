/** `(element) => probe | null`, for the page: see `probe-script.ts`. */
export const VUE_PROBE_SCRIPT = String.raw`
  const vueProbe = (el) => {
    const MAX_KIDS = 200, MAX_DEPTH = 40;
    const KINDS = { 'v-fgt': 'f', Fragment: 'f', 'v-txt': 't', Text: 't', 'v-cmt': 'm', Comment: 'm', 'v-stc': 's', Static: 's' };
    const kindOf = (vnode) => {
      if (!vnode || typeof vnode !== 'object') return '?';
      if (typeof vnode.type === 'string') return 'e:' + clip(vnode.type, 100);
      if (typeof vnode.type === 'symbol') return KINDS[vnode.type.description] || '?';
      return 'c';
    };
    const listOf = (vnode) => (vnode && Array.isArray(vnode.children) ? vnode.children : []);
    // The place, among a parent's children, of the one 'hit' accepts. What
    // v-for and slots render is one more level down.
    const placeIn = (vnode, hit) => {
      const holds = (v, level) => !!v && typeof v === 'object' && (hit(v) || (kindOf(v) === 'f' && level < 8 && listOf(v).some((child) => holds(child, level + 1))));
      const kids = listOf(vnode);
      return { slots: kids.length <= MAX_KIDS ? kids.map(kindOf) : [], slot: kids.findIndex((v) => holds(v, 0)) };
    };
    const fileOf = (instance) => {
      const file = instance && instance.type && instance.type.__file;
      return typeof file === 'string' ? clip(file, 4096) : null;
    };
    const namesIn = (ctx, type) => {
      const names = new Set();
      for (const name of [type.__name, type.name]) if (typeof name === 'string' && name) names.add(name);
      for (const scope of [ctx.devtoolsRawSetupState, ctx.type.components, ctx.appContext && ctx.appContext.components]) {
        if (!scope || typeof scope !== 'object') continue;
        for (const key of Object.keys(scope)) if (scope[key] === type) names.add(key);
      }
      return Array.from(names).slice(0, 20).map((name) => clip(name, 100));
    };
    const inheritedBy = (vnode, ctx) =>
      ctx.subTree === vnode && ctx.attrs ? Object.keys(ctx.attrs).slice(0, MAX_PROPS).map((name) => clip(name, 200)) : [];
    const contentOf = (children) => (children == null || children === '' ? 'none' : typeof children === 'string' ? 'text' : Array.isArray(children) ? 'nodes' : 'other');

    // The element around, when the same template wrote it.
    const parentOf = (dom, ctx, hit, depth) => {
      const parent = dom && dom.parentElement;
      const vnode = parent && parent.__vnode;
      if (!vnode || vnode.ctx !== ctx || depth >= MAX_DEPTH) return null;
      return Object.assign(elementNode(vnode, parent, ctx, depth + 1), placeIn(vnode, hit));
    };
    const elementNode = (vnode, dom, ctx, depth) => ({
      tag: clip(vnode.type, 100),
      props: propsOf(vnode.props),
      content: contentOf(vnode.children),
      text: typeof vnode.children === 'string' && vnode.children.length <= 500 ? vnode.children : null,
      inherited: inheritedBy(vnode, ctx),
      fixed: false,
      parent: parentOf(dom, ctx, (v) => v === vnode || (typeof v.type === 'string' && v.el === dom), depth),
    });
    // Its place at the top of the template, when that has several elements.
    const rootOf = (ctx, hit) => {
      const place = kindOf(ctx.subTree) === 'f' ? placeIn(ctx.subTree, hit) : null;
      return place && place.slot >= 0 ? place : null;
    };
    // The component around, when the same template wrote it: its slot holds the element.
    const withinOf = (instance, ctx, depth) => {
      for (let at = instance; at && at !== ctx; at = at.parent) {
        if (at.vnode && at.vnode.ctx === ctx) return depth < 8 ? usageOf(at, depth + 1) : null;
      }
      return null;
    };
    const usageOf = (instance, depth) => {
      const used = instance.vnode, ctx = used.ctx;
      const hit = (v) => v.component === instance;
      return {
        names: namesIn(ctx, instance.type),
        node: {
          tag: '', props: propsOf(used.props), content: 'other', text: null, inherited: inheritedBy(used, ctx), fixed: false,
          parent: parentOf(used.el, ctx, hit, 0),
          root: rootOf(ctx, hit),
          within: withinOf(instance.parent, ctx, depth),
        },
      };
    };

    // Vue inserts long static markup as one block of HTML: the elements in it
    // have no vnode of their own, only their attributes and text.
    const staticBlock = () => {
      let top = el;
      while (top.parentElement && !top.parentElement.__vnode && top.parentElement !== document.body && !top.parentElement.__vue_app__) top = top.parentElement;
      const covers = (v) => {
        for (let n = v.el; n; n = n.nextSibling) { if (n === top) return true; if (n === v.anchor) return false; }
        return false;
      };
      const search = (v, level) => {
        for (const child of listOf(v)) {
          const kind = kindOf(child);
          if (kind === 's' && covers(child)) return child;
          const found = kind === 'f' && level < 8 ? search(child, level + 1) : null;
          if (found) return found;
        }
        return null;
      };
      const around = top.parentElement;
      if (around && around.__vnode) {
        const block = search(around.__vnode, 0);
        return block && { block, top, instance: around.__vueParentComponent };
      }
      for (const step of ['previousSibling', 'nextSibling']) {
        for (let n = top[step], i = 0; n && i < 500; n = n[step], i++) {
          const instance = n.__vueParentComponent;
          const block = instance && search(instance.subTree, 0);
          if (block) return { block, top, instance };
        }
      }
      return null;
    };
    const staticNode = (dom, top, ctx, depth) => {
      const texts = Array.from(dom.childNodes);
      const onlyText = texts.length > 0 && texts.every((n) => n.nodeType === 3);
      return {
        tag: clip(dom.localName, 100),
        props: { complete: dom.attributes.length <= MAX_PROPS, list: Array.from(dom.attributes).slice(0, MAX_PROPS).map((a) => [clip(a.name, 200), a.value.length <= MAX_VALUE ? a.value : null]) },
        content: texts.length === 0 ? 'none' : onlyText ? 'text' : 'nodes',
        text: onlyText && dom.textContent.length <= 500 ? dom.textContent : null,
        inherited: [],
        fixed: true,
        parent: depth >= MAX_DEPTH ? null : dom === top
          ? parentOf(dom, ctx, () => false, depth)
          : Object.assign(staticNode(dom.parentElement, top, ctx, depth + 1), { slots: [], slot: -1 }),
      };
    };

    const vnode = el.__vnode;
    const fixed = vnode ? null : staticBlock();
    const ctx = vnode ? vnode.ctx : fixed && fixed.block.ctx;
    if (!ctx || !ctx.type || (vnode && typeof vnode.type !== 'string')) return null;
    const node = vnode
      ? Object.assign(elementNode(vnode, el, ctx, 0), { root: rootOf(ctx, (v) => v === vnode || (typeof v.type === 'string' && v.el === el)) })
      : Object.assign(staticNode(el, fixed.top, ctx, 0), { root: null });
    node.within = withinOf(vnode ? el.__vueParentComponent : fixed.instance, ctx, 0);
    const owners = [];
    for (let at = ctx; at && at.vnode && at.vnode.ctx && owners.length < MAX_OWNERS; at = at.vnode.ctx) {
      const { props, children } = at.vnode;
      const given = !!children || !!(props && Object.keys(props).some((key) => key !== 'key'));
      owners.push(Object.assign(usageOf(at, 0), { file: fileOf(at.vnode.ctx), given }));
    }
    const file = fileOf(ctx);
    // Production builds do not name their files.
    if (!file && owners.every((owner) => !owner.file)) return null;
    const name = ctx.type.__name || ctx.type.name;
    return {
      framework: 'vue',
      name: typeof name === 'string' ? clip(name, 100) : '',
      file,
      node,
      owners,
      outer: !!vnode && (ctx.subTree === vnode || listOf(vnode).some((v) => v && v.key === '_default')),
    };
  };
`;
