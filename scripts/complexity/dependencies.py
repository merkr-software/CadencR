"""Static file dependencies within the measured source set."""
import posixpath as path
import re


def typescript_target(file, node, files):
    source = node.child_by_field_name("source")
    if not source or any(child.type == "type" for child in node.children):
        return None
    # Mixed imports create edges only if at least one binding is a value.
    for child in node.named_children:
        if child.type in ("import_clause", "export_clause"):
            clause = child.named_children
            if len(clause) == 1 and clause[0].type == "named_imports":
                clause = clause[0].named_children
            if clause and all(item.children and item.children[0].type == "type" for item in clause):
                return None
    spec = source.text.decode()[1:-1]
    if spec.startswith("@/") and file.startswith("packages/desktop/"):
        base = "packages/desktop/src/" + spec[2:]
    elif spec.startswith("."):
        base = path.join(path.dirname(file), spec)
    else:
        return None
    base = path.normpath(base).removesuffix(".js")
    return next((base + suffix for suffix in ("", ".ts", ".tsx", "/index.ts", "/index.tsx")
                 if base + suffix in files), None)


def use_paths(node, prefix=()):
    """Expand grouped Rust imports, preserving module prefixes and dropping aliases."""
    if node.type == "use_list":
        for child in node.named_children:
            yield from use_paths(child, prefix)
    elif node.type == "scoped_use_list":
        parts = node.child_by_field_name("path").text.decode().split("::")
        yield from use_paths(node.child_by_field_name("list"), (*prefix, *parts))
    elif node.type == "use_as_clause":
        yield from use_paths(node.child_by_field_name("path"), prefix)
    elif not node.type.endswith("comment"):
        yield (*prefix, *node.text.decode().split("::"))


def rust_targets(file, node, files, inline):
    root, relative = file.split("/src/", 1)
    module = relative[:-3].split("/")
    if module[-1] in ("main", "lib", "mod"):
        module.pop()
    for parts in use_paths(node.child_by_field_name("argument")):
        if parts[0] not in ("crate", "self", "super"):
            continue
        base = [] if parts[0] == "crate" else module + list(inline)
        for part in parts:
            if part == "super" and base:
                base.pop()
            elif part not in ("crate", "self", "*"):
                base.append(part)
        target = module_file(root, base, files)
        if target:
            yield target


def module_file(root, parts, files):
    """Strip imported symbols until a file-backed module is found."""
    for end in range(len(parts), 0, -1):
        stem = root + "/src/" + "/".join(parts[:end])
        target = next((p for p in (stem + ".rs", stem + "/mod.rs") if p in files), None)
        if target:
            return target
    return None


def rust_path_targets(file, text, files):
    """Modules named by the absolute paths of an expression, a type or a macro call."""
    root = file.split("/src/", 1)[0]
    for name in re.findall(r"\bcrate::(\w+(?:::\w+)*)", text):
        target = module_file(root, name.split("::"), files)
        if target:
            yield target


def cyclic_edges(graph):
    """Kosaraju SCCs. Track internal edges so growth in an existing cycle is visible."""
    reverse = {file: set() for file in graph}
    for source, targets in graph.items():
        for target in targets:
            reverse[target].add(source)

    visited = set()
    order = []

    def visit(file):
        if file not in visited:
            visited.add(file)
            for target in graph[file]:
                visit(target)
            order.append(file)

    for file in graph:
        visit(file)

    edges = {}
    while order:
        component = set()
        stack = [order.pop()]
        while stack:
            file = stack.pop()
            if file in visited:
                visited.remove(file)
                component.add(file)
                stack.extend(reverse[file])
        for file in component:
            for target in graph[file] & component:
                edges[f"{file} -> {target}"] = 1
    return edges
