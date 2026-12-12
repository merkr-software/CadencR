import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from dependencies import cyclic_edges
from metrics import LIMITS
from source import analyze, production


class SyntaxTests(unittest.TestCase):
    def test_scope(self):
        for file in ("packages/service/src/tests/a.rs", "packages/service/src/b_tests.rs",
                     "packages/desktop/electron/main.test.ts", "packages/desktop/src/api/generated/x.ts",
                     "packages/service/vendor/a/src/lib.rs", "packages/desktop/src/routeTree.gen.ts"):
            self.assertFalse(production(file))
        self.assertTrue(production("plugins/providers/demo/src/lib.rs"))
        self.assertTrue(production("packages/desktop/electron/main.ts"))

    def test_typescript_nested_functions_and_syntax(self):
        source = b"""
          const nul = "\0";
          type State = { items: import("./items").Item[] | null };
          const outer = (x) => {
            // if (a || b) {}
            const inner = (b) => b && x ? "if (foo)" : null;
            if (x || inner(x)) return <div />;
            switch (x) { case 1: return 1; default: return 2; }
          };
        """
        result = analyze("app.tsx", source, set())
        self.assertEqual([(n, v) for n, v, _ in result.functions], [("outer.inner", 3), ("outer", 4)])

    def test_parse_failure_includes_file(self):
        with self.assertRaisesRegex(ValueError, "bad.ts:1"):
            analyze("bad.ts", b"function broken( {", set())

    def test_rust_match_guard_try_and_inline_tests(self):
        source = b"""
          #[cfg(test)]
          #[allow(dead_code)]
          mod tests { use crate::a; fn check() { if true {} } }
          fn run(raw: String) {
            let item = parse(&raw)?;
            match item { A if x && y => a(), B => b(), _ => c() }
          }
        """
        result = analyze("packages/demo/src/main.rs", source, {"packages/demo/src/a.rs"})
        self.assertEqual(result.functions, [("run", 6, 5)])
        self.assertFalse(result.edges)

    def test_value_imports_and_reexports(self):
        root = "packages/desktop/src/"
        files = {root + p for p in ("a.ts", "b/index.tsx", "c.ts", "d.ts", "e.ts", "f.ts")}
        source = b"""
          import type { A } from "./a";
          import B from "@/b";
          export { C, type X } from "./c.js";
          import { type D } from "./d";
          export type { E } from "./e";
          import "./f";
        """
        self.assertEqual(analyze(root + "app.ts", source, files).edges,
                         {root + p for p in ("b/index.tsx", "c.ts", "f.ts")})

    def test_rust_grouped_relative_imports(self):
        root = "packages/demo/src/"
        files = {root + p for p in ("a/mod.rs", "a/b.rs", "a/c.rs", "d.rs")}
        source = b"use super::c::Thing; use crate::{a::b::F, d::{X as Y, Z}};"
        self.assertEqual(analyze(root + "a/app.rs", source, files).edges,
                         {root + p for p in ("a/c.rs", "a/b.rs", "d.rs")})

    def test_edges_inside_components_only(self):
        graph = {"a": {"b", "c"}, "b": {"a"}, "c": {"d"}, "d": {"c"}}
        self.assertEqual(set(cyclic_edges(graph)), {"a -> b", "b -> a", "c -> d", "d -> c"})


class CommandTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.src = self.root / "packages/demo/src"
        self.src.mkdir(parents=True)
        self.tool = Path(__file__).resolve().parent
        directory = self.root / "scripts/complexity"
        directory.mkdir(parents=True)
        self.baseline = directory / "baseline.json"
        self.write_caps({})
        (directory / "cycle_edges.txt").write_text("")
        self.git("init", "-q")

    def write_caps(self, caps):
        budgets = {"cyclomatic": caps, "tiny_files": {}, "duplicate_bodies": {}}
        self.baseline.write_text(json.dumps({"limits": LIMITS, "exceptions": budgets}))

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com",
             "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", *args],
            cwd=self.root, text=True,
            env={k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
        ).strip()

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-qm", "test")

    def run_tool(self, *args, status=0):
        proc = subprocess.run([sys.executable, self.tool, *args, "--json", "report.json"],
                              cwd=self.root, text=True, capture_output=True)
        self.assertEqual(proc.returncode, status, proc.stderr)
        return proc.stderr, json.loads((self.root / "report.json").read_text())

    def test_same_score_allowed_increase_rejected_and_improvement_retired(self):
        file = self.src / "a.ts"
        name = "packages/demo/src/a.ts::run"
        self.write_caps({name: 21})
        file.write_text("function run() {" + "if(x)y();" * 20 + "}")
        self.commit()
        self.run_tool("--check")
        file.write_text("\nfunction run() {" + "if(x)y();" * 21 + "}")
        error, _ = self.run_tool("--check", status=1)
        self.assertIn("21 to 22: packages/demo/src/a.ts:2 run", error)
        self.run_tool("--tighten", status=1)
        self.write_caps({name: 22})
        error, _ = self.run_tool("--check", "--base", "HEAD", status=1)
        self.assertIn("21 to 22", error)
        file.write_text("function run() {}")
        self.run_tool("--tighten")
        self.assertEqual(json.loads(self.baseline.read_text())["exceptions"]["cyclomatic"], {})

    def test_new_cycles_duplicates_and_fragmentation(self):
        body = " { " + "doSomething(a, b);" * 20 + " }"
        (self.src / "a.ts").write_text('import "./b"; function f()' + body)
        (self.src / "b.ts").write_text('import "./a"; function g() /*comment*/' + body)
        for i in range(4):
            (self.src / f"{i}.ts").write_text("export const foo = 1;")
        self.commit()
        error, report = self.run_tool("--check", status=1)
        for group in ("cycle_edges", "duplicate_bodies", "tiny_files"):
            self.assertIn(group, error)
        self.assertEqual(len(report["metrics"]["cycle_edges"]), 2)
        self.assertIn("a.ts:1", error)

    def test_changes_ignore_bulk_pairs_and_preserve_spaces(self):
        for i in range(21):
            (self.src / f"name {i}.ts").write_text("export const foo = 1;")
        self.commit()
        for i in range(2):
            (self.src / f"name {i}.ts").write_text("export const foo = 2;")
        self.commit()
        _, report = self.run_tool()
        history = report["history"]
        self.assertEqual(history["commits"], 2)
        self.assertEqual(history["changes"]["packages/demo/src/name 1.ts"], 2)
        self.assertEqual(history["co_changes"],
                         {"packages/demo/src/name 0.ts + packages/demo/src/name 1.ts": 1})
