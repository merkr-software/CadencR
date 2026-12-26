import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from dependencies import cyclic_edges
import domains
from domains import wrong_way_links
from metrics import LIMITS
from source import analyze, production


# Layers of an invented service: the real ones leave `domains.py` as they become crates.
INVENTED_SERVICE = {"RANK": {"low": 0, "high": 1, "server": 2},
                    "LAYER": {"lamp": "low", "roof": "high"}}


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

    def test_rust_paths_outside_imports(self):
        root = "packages/demo/src/"
        files = {root + p for p in ("a.rs", "b.rs", "c/mod.rs", "d.rs")}
        source = b"""
          fn run(x: crate::a::Thing) { crate::b::go(); log!("{}", crate::c::name()); }
          #[cfg(test)]
          fn check() { crate::d::go(); }
        """
        result = analyze(root + "app.rs", source, files)
        self.assertEqual(result.paths, {root + p for p in ("a.rs", "b.rs", "c/mod.rs")})
        self.assertFalse(result.edges)

    def test_domain_links_follow_the_layers(self):
        root = "packages/service/src/"
        lamp, roof, state = (root + p for p in ("domain/lamp/mod.rs", "domain/roof/mod.rs",
                                                "app_state.rs"))
        graph = {
            lamp: {roof, state, root + "domain/mod.rs"},
            roof: {lamp, state},
            root + "domain/mod.rs": {lamp},
            "packages/demo/src/lamp.rs": {roof},
        }
        upward = {"low -> high": [f"{lamp} uses roof"]}
        with patch.multiple(domains, **INVENTED_SERVICE, CLOSED=set()):
            self.assertEqual(wrong_way_links(graph), upward)
        with patch.multiple(domains, **INVENTED_SERVICE, CLOSED={"low"}):
            self.assertEqual(wrong_way_links(graph),
                             upward | {"low -> server": [f"{lamp} uses app_state"]})

    def test_new_domain_module_needs_a_layer(self):
        with self.assertRaisesRegex(ValueError, "add `novel` to a layer"):
            wrong_way_links({"packages/service/src/domain/novel/routes.rs": set()})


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

    def use_layers_of_the_invented_service(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.tool = shutil.copytree(self.tool, Path(temp.name) / "tool")
        with (self.tool / "domains.py").open("a") as file:
            file.writelines(f"{name} = {value}\n" for name, value in INVENTED_SERVICE.items())

    def write_caps(self, caps):
        budgets = {"cyclomatic": caps, "tiny_files": {}, "duplicate_bodies": {}}
        self.baseline.write_text(json.dumps({"limits": LIMITS, "exceptions": budgets}))

    GIT_CONFIG = ("-c", "user.name=Test", "-c", "user.email=test@example.com",
                  "-c", "commit.gpgsign=false")

    def clean_env(self, extra=None):
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        if extra:
            env.update(extra)
        return env

    def git(self, *args, env=None):
        return subprocess.check_output(
            ["git", *self.GIT_CONFIG, "-c", "core.hooksPath=/dev/null", *args],
            cwd=self.root, text=True, env=self.clean_env(env),
        ).strip()

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-qm", "test")

    def run_raw(self, *args, status=0, env=None):
        proc = subprocess.run([sys.executable, self.tool, *args],
                              cwd=self.root, text=True, capture_output=True, env=self.clean_env(env))
        self.assertEqual(proc.returncode, status, f"stdout={proc.stdout}\nstderr={proc.stderr}")
        return proc.stdout, proc.stderr

    def run_tool(self, *args, status=0):
        _, stderr = self.run_raw(*args, "--json", "report.json", status=status)
        return stderr, json.loads((self.root / "report.json").read_text())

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

    def test_domain_link_rejected_even_against_a_base_without_the_metric(self):
        self.use_layers_of_the_invented_service()
        source = self.root / "packages/service/src/domain/lamp/mod.rs"
        target = self.root / "packages/service/src/domain/roof/mod.rs"
        for file in (source, target):
            file.parent.mkdir(parents=True)
            file.write_text("fn run() {}")
        old = json.loads(self.baseline.read_text())
        del old["limits"]["domain_links"]
        self.baseline.write_text(json.dumps(old))
        self.commit()
        self.write_caps({})
        self.git("add", ".")
        self.run_tool("--check", "--base", "HEAD")
        source.write_text("use crate::domain::roof::run;")
        error, _ = self.run_tool("--check", "--base", "HEAD", status=1)
        self.assertIn("domain_links grew from 0 to 1: low -> high", error)
        self.assertIn("domain/lamp/mod.rs uses roof", error)

    def test_moved_code_keeps_its_allowances(self):
        big = "function run() {" + "if(x)y();" * 21 + "}\n"
        self.write_caps({"packages/demo/src/a.ts::run": 22})
        (self.src / "a.ts").write_text(big)
        tiny = self.src / "small"
        tiny.mkdir()
        for i in range(6):
            (tiny / f"{i}.ts").write_text(f'export const value{i} = "{i}";\n')
        budgets = json.loads(self.baseline.read_text())
        budgets["exceptions"]["tiny_files"] = {"packages/demo/src/small": 6}
        self.baseline.write_text(json.dumps(budgets))
        self.commit()
        self.git("mv", "packages/demo", "packages/moved")
        self.run_tool("--check", status=1)
        self.run_tool("--tighten")
        exceptions = json.loads(self.baseline.read_text())["exceptions"]
        self.assertEqual(exceptions["cyclomatic"], {"packages/moved/src/a.ts::run": 22})
        self.assertEqual(exceptions["tiny_files"], {"packages/moved/src/small": 6})
        self.git("add", ".")
        self.run_tool("--check", "--base", "HEAD")
        self.run_tool("--check", "--staged", "--base", "HEAD")
        budgets = json.loads(self.baseline.read_text())
        budgets["exceptions"]["cyclomatic"]["packages/moved/src/a.ts::run"] = 23
        self.baseline.write_text(json.dumps(budgets))
        error, _ = self.run_tool("--check", "--base", "HEAD", status=1)
        self.assertIn("22 to 23: packages/moved/src/a.ts", error)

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

    def test_staged_checks_index_not_working_tree(self):
        a = self.src / "a.ts"
        b = self.src / "b.ts"
        a.write_text("function run() { return 1; }\n")
        b.write_text("export const ok = 1;\n")
        self.commit()

        # Stage a regression, then clean up the working tree without staging:
        # --staged must still fail on the staged version.
        a.write_text("function run() {" + "if(x)y();" * 22 + "}\n")
        self.git("add", "packages/demo/src/a.ts")
        a.write_text("function run() { return 1; }\n")
        _, stderr = self.run_raw("--check", "--staged", "--base", "HEAD", "--quiet", status=1)
        self.assertIn("20 to 23: packages/demo/src/a.ts:1 run", stderr)

        # Stage the clean version, then leave an unstaged syntax error and an
        # unstaged deletion in the working tree: --staged must pass.
        self.git("add", "packages/demo/src/a.ts")
        a.write_text("function broken( {\n")
        b.unlink()
        stdout, stderr = self.run_raw("--check", "--staged", "--base", "HEAD", "--quiet")
        self.assertEqual(stderr, "")
        self.assertIn("complexity: 2 files, 1 functions ok", stdout)
        self.assertNotIn("co_changes:", stdout)

    def test_staged_baseline_relaxation_tightening_add_and_delete(self):
        a = self.src / "a.ts"
        name = "packages/demo/src/a.ts::run"
        self.write_caps({name: 21})
        a.write_text("function run() {" + "if(x)y();" * 20 + "}\n")
        self.commit()

        # Relaxing baseline.json in staging (even after reverting working tree) fails against HEAD.
        self.write_caps({name: 22})
        self.git("add", "scripts/complexity/baseline.json")
        self.write_caps({name: 21})
        _, stderr = self.run_raw("--check", "--staged", "--base", "HEAD", status=1)
        self.assertIn("21 to 22", stderr)
        self.git("add", "scripts/complexity/baseline.json")

        # Adding an allowed cycle edge in staging fails against HEAD.
        cycles = self.root / "scripts/complexity/cycle_edges.txt"
        cycles.write_text("packages/demo/src/a.ts -> packages/demo/src/b.ts\n")
        self.git("add", "scripts/complexity/cycle_edges.txt")
        _, stderr = self.run_raw("--check", "--staged", "--base", "HEAD", status=1)
        self.assertIn("cycle_edges grew from 0 to 1", stderr)
        cycles.write_text("")
        self.git("add", "scripts/complexity/cycle_edges.txt")

        # Tightening baseline.json without staging the code reduction fails.
        self.write_caps({})
        self.git("add", "scripts/complexity/baseline.json")
        _, stderr = self.run_raw("--check", "--staged", "--base", "HEAD", status=1)
        self.assertIn("20 to 21", stderr)

        # Staging both the simplified code and tightened baseline passes.
        a.write_text("function run() { return 0; }\n")
        self.git("add", "packages/demo/src/a.ts")
        self.run_raw("--check", "--staged", "--base", "HEAD", "--quiet")

        # Newly staged production file with regression fails; staging its removal passes.
        added = self.src / "added.ts"
        added.write_text("function bad() {" + "if(x)y();" * 21 + "}\n")
        self.git("add", "packages/demo/src/added.ts")
        _, stderr = self.run_raw("--check", "--staged", "--base", "HEAD", status=1)
        self.assertIn("packages/demo/src/added.ts:1 bad", stderr)
        self.git("rm", "-f", "packages/demo/src/added.ts")
        self.run_raw("--check", "--staged", "--base", "HEAD", "--quiet")

    def test_staged_unborn_head_and_custom_git_index_file(self):
        a = self.src / "a.ts"
        a.write_text("function clean() { return 1; }\n")
        self.git("add", ".")
        # Before the first commit (unborn HEAD), --base HEAD must not crash.
        stdout, _ = self.run_raw("--check", "--staged", "--base", "HEAD", "--quiet")
        self.assertIn("complexity: 1 files, 1 functions ok", stdout)

        a.write_text("function clean() {" + "if(x)y();" * 21 + "}\n")
        self.git("add", "packages/demo/src/a.ts")
        _, stderr = self.run_raw("--check", "--staged", "--base", "HEAD", "--quiet", status=1)
        self.assertIn("20 to 22", stderr)

        # Commit a clean tree, then stage a regression only in an alternate GIT_INDEX_FILE
        # (matching how `git commit -a` and `git commit --only` invoke pre-commit hooks).
        a.write_text("function clean() { return 1; }\n")
        self.commit()
        alt_index = str(self.root / ".git" / "alt-index")
        alt_env = {"GIT_INDEX_FILE": alt_index}
        self.git("read-tree", "HEAD", env=alt_env)
        a.write_text("function clean() {" + "if(x)y();" * 21 + "}\n")
        self.git("add", "packages/demo/src/a.ts", env=alt_env)
        a.write_text("function clean() { return 1; }\n")

        self.run_raw("--check", "--staged", "--base", "HEAD", "--quiet")
        _, stderr = self.run_raw(
            "--check", "--staged", "--base", "HEAD", "--quiet",
            status=1, env=alt_env,
        )
        self.assertIn("20 to 22: packages/demo/src/a.ts:1 clean", stderr)

    def test_staged_rejects_tighten(self):
        _, stderr = self.run_raw("--staged", "--tighten", status=2)
        self.assertIn("--staged cannot be used with --tighten", stderr)

    def test_staged_edge_cases_quiet_symlinks_conflicts_and_spaces(self):
        # Spaces in filename + unused allowance hint under --quiet + --inventory --quiet + --quiet --json.
        spaced = self.src / "with space.ts"
        name = "packages/demo/src/with space.ts::run"
        self.write_caps({name: 21})
        spaced.write_text("function run() { return 1; }\n")
        self.commit()

        stdout, _ = self.run_raw("--check", "--staged", "--base", "HEAD", "--quiet")
        self.assertEqual(len(stdout.strip().splitlines()), 1)
        self.assertIn("pnpm run check:complexity -- --tighten", stdout)

        inv_out, _ = self.run_raw("--staged", "--quiet")
        self.assertIn("complexity: 1 files, 1 functions", inv_out)

        _, report = self.run_tool("--check", "--staged", "--base", "HEAD", "--quiet")
        self.assertEqual(report["history"]["commits"], 1)

        # Staged syntax error fails even when working tree is fixed without staging.
        spaced.write_text("function broken( {\n")
        self.git("add", "packages/demo/src/with space.ts")
        spaced.write_text("function run() { return 1; }\n")
        _, stderr = self.run_raw("--check", "--staged", "--base", "HEAD", status=1)
        self.assertIn("cannot parse", stderr)
        self.git("add", "packages/demo/src/with space.ts")

        # Staged symlink resolves to its target file instead of crashing on the link path text.
        link = self.src / "alias.ts"
        link.symlink_to("with space.ts")
        self.git("add", "packages/demo/src/alias.ts")
        self.run_raw("--check", "--staged", "--base", "HEAD", "--quiet")

        # Non-existent explicit base ref fails loudly.
        _, stderr = self.run_raw("--check", "--staged", "--base", "does-not-exist", status=1)
        self.assertIn("Base revision not found: does-not-exist", stderr)

        # Unmerged conflict on an unrelated README.md is ignored; on a production file it fails.
        blob = subprocess.check_output(
            ["git", "hash-object", "-w", "--stdin"], cwd=self.root, text=True,
            input="conflict\n", env=self.clean_env(),
        ).strip()
        subprocess.run(
            ["git", "update-index", "--index-info"], cwd=self.root, text=True, check=True,
            input=f"100644 {blob} 1\tREADME.md\n", env=self.clean_env(),
        )
        self.run_raw("--check", "--staged", "--base", "HEAD", "--quiet")
        subprocess.run(
            ["git", "update-index", "--index-info"], cwd=self.root, text=True, check=True,
            input=f"100644 {blob} 2\tpackages/demo/src/conflict.ts\n", env=self.clean_env(),
        )
        _, stderr = self.run_raw("--check", "--staged", "--base", "HEAD", status=1)
        self.assertIn("Unmerged staged path: packages/demo/src/conflict.ts", stderr)

    def test_real_git_commit_hook_blocks_regressions_under_commit_a_and_only(self):
        a = self.src / "a.ts"
        b = self.src / "b.ts"
        a.write_text("function run() { return 1; }\n")
        b.write_text("export const ok = 1;\n")
        self.commit()

        hook = self.root / ".git" / "hooks" / "pre-commit"
        hook.write_text(
            "#!/bin/sh\n"
            f'exec "{sys.executable}" "{self.tool}" --check --staged --base HEAD --quiet\n'
        )
        hook.chmod(0o755)

        def run_commit(*args):
            return subprocess.run(
                ["git", *self.GIT_CONFIG, "commit", *args],
                cwd=self.root, text=True, capture_output=True, env=self.clean_env(),
            )

        # `git commit -a` uses a temporary index; the hook must block the regression.
        a.write_text("function run() {" + "if(x)y();" * 22 + "}\n")
        b.write_text("export const ok = 2;\n")
        blocked_all = run_commit("-am", "regression via -a")
        self.assertEqual(blocked_all.returncode, 1, blocked_all.stderr)
        self.assertIn("20 to 23: packages/demo/src/a.ts:1 run", blocked_all.stderr)

        # `git commit --only b.ts` commits only the clean file despite the unstaged regression in a.ts.
        allowed_only = run_commit("--only", "packages/demo/src/b.ts", "-m", "clean only")
        self.assertEqual(allowed_only.returncode, 0, allowed_only.stderr)

        # `git commit --only a.ts` commits the regressed file and must be blocked.
        blocked_only = run_commit("--only", "packages/demo/src/a.ts", "-m", "bad only")
        self.assertEqual(blocked_only.returncode, 1, blocked_only.stderr)
        self.assertIn("20 to 23: packages/demo/src/a.ts:1 run", blocked_only.stderr)

        # `git commit -a` with an unstaged deletion of a clean file succeeds cleanly.
        a.write_text("function run() { return 1; }\n")
        b.unlink()
        deleted_all = run_commit("-am", "delete b via -a")
        self.assertEqual(deleted_all.returncode, 0, deleted_all.stderr)
