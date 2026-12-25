"""Collect production metrics in one traversal of each syntax tree."""
from dataclasses import dataclass, field
import hashlib
import re

from tree_sitter import Language, Parser
import tree_sitter_rust
import tree_sitter_typescript

from dependencies import rust_path_targets, rust_targets, typescript_target

PARSERS = {
    "rs": Parser(Language(tree_sitter_rust.language())),
    "ts": Parser(Language(tree_sitter_typescript.language_typescript())),
    "tsx": Parser(Language(tree_sitter_typescript.language_tsx())),
}
FUNCTIONS = {
    "arrow_function", "function_expression", "function_declaration", "method_definition",
    "generator_function", "generator_function_declaration", "function_item", "closure_expression",
}
DECISIONS = {
    "if_statement", "for_statement", "for_in_statement", "while_statement", "do_statement",
    "switch_case", "catch_clause", "ternary_expression", "if_expression", "while_expression",
    "for_expression", "try_expression",
}


def production(file):
    return (re.match(r"^(packages/[^/]+/(src|electron)|plugins/providers/[^/]+/src)/", file)
            and file.endswith((".ts", ".tsx", ".rs"))
            and not re.search(r"/(__tests__|tests?|fixtures|generated)/|\.(test|spec|gen|d)\.tsx?$"
                              r"|/(tests?(_\w+)?|\w+_tests?)\.rs$", file))


@dataclass
class Source:
    edges: set = field(default_factory=set)
    # Modules named by a full `crate::` path outside a `use`.
    paths: set = field(default_factory=set)
    functions: list = field(default_factory=list)
    lines: set = field(default_factory=set)
    clones: list = field(default_factory=list)


def decisions(node):
    if node.type == "match_block":
        return max(0, sum(child.type == "match_arm" for child in node.named_children) - 1)
    if node.type == "match_pattern":
        return int(node.child_by_field_name("condition") is not None)
    if node.type == "binary_expression":
        op = node.child_by_field_name("operator")
        return int(op is not None and op.type in ("&&", "||", "??"))
    return int(node.type in DECISIONS)


def label(node):
    name = node.child_by_field_name("name")
    if not name and node.parent.type in ("variable_declarator", "let_declaration", "pair"):
        name = (node.parent.child_by_field_name("name") or node.parent.child_by_field_name("pattern")
                or node.parent.child_by_field_name("key"))
    return name.text.decode() if name else "<anonymous>"


def production_children(node):
    skip = False
    for child in node.children:
        if child.type.endswith("comment"):
            continue
        if child.type == "attribute_item":
            skip |= re.sub(rb"\s", b"", child.text) in (b"#[cfg(test)]", b"#[test]", b"#[tokio::test]")
        elif skip:
            skip = False
            continue
        yield child


def analyze(file, data, files):
    result = Source()
    parser = PARSERS[file.rsplit(".", 1)[1]]
    tree = parser.parse(data.replace(b"\0", b"\\x00"))
    if tree.root_node.has_error and not file.endswith(".rs"):
        # The TS grammar rejects import("module").Type[] in type annotations.
        fixed = re.sub(rb"""import\(["'][^"'\n]+["']\)(?=\.\w+\[\])""", b"Imported", data)
        tree = parser.parse(fixed.replace(b"\0", b"\\x00"))
    tokens = []

    def visit(node, scope, inline):
        kind = node.type
        if node.is_error or node.is_missing:
            raise ValueError(f"{file}:{node.start_point.row + 1}: cannot parse {node.text[:80]!r}")
        if kind in ("import_statement", "export_statement"):
            target = typescript_target(file, node, files)
            if target:
                result.edges.add(target)
        elif kind == "use_declaration":
            result.edges.update(rust_targets(file, node, files, inline))
        elif kind in ("scoped_identifier", "scoped_type_identifier", "token_tree"):
            result.paths.update(rust_path_targets(file, node.text.decode(), files))
        elif kind == "mod_item":
            inline = (*inline, label(node))
        if not node.child_count:
            result.lines.add(node.start_point.row)
            tokens.append(node.text)
            return 0
        if kind in FUNCTIONS:
            scope = (*scope, label(node))
            body = node.child_by_field_name("body")
            score = 1
            for child in production_children(node):
                start = len(tokens)
                score += visit(child, scope, inline)
                if child == body and len(tokens) - start >= 100:
                    # Token boundaries preserve strings, ignoring whitespace and comments.
                    digest = hashlib.sha256(b"\0".join(tokens[start:])).hexdigest()[:20]
                    result.clones.append((digest, child.start_point.row + 1, len(tokens) - start))
            result.functions.append((".".join(scope), score, node.start_point.row + 1))
            return 0
        if kind in ("class_declaration", "trait_item", "mod_item"):
            scope = (*scope, label(node))
        elif kind == "impl_item":
            scope = (*scope, node.child_by_field_name("type").text.decode())
        return decisions(node) + sum(visit(child, scope, inline) for child in production_children(node))

    visit(tree.root_node, (), ())
    result.edges.discard(file)
    result.paths.discard(file)
    return result
