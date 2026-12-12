"""Metrics and budgets share identities independent of file order and line numbers."""
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path
import subprocess

from dependencies import cyclic_edges
from source import analyze, production

LIMITS = {"cyclomatic": 20, "cycle_edges": 0, "duplicate_bodies": 1, "tiny_files": 5}


def git(*args):
    return subprocess.check_output(["git", *args]).decode()


def history(files):
    log = git("log", "--no-merges", "--no-renames", "-200", "--format=commit:%H", "--name-only", "-z")
    commits = []
    for field in log.split("\0"):
        if not field:
            continue
        if field.startswith("commit:") and "/" not in field:
            commits.append(set())
        elif field.removeprefix("\n") in files:
            commits[-1].add(field.removeprefix("\n"))
    changes = Counter()
    pairs = Counter()
    for touched in commits:
        changes.update(touched)
        if len(touched) <= 20:
            pairs.update(" + ".join(pair) for pair in combinations(sorted(touched), 2))
    return {"commits": len(commits), "changes": changes, "co_changes": pairs}


def measure(files):
    graph = {}
    scores = defaultdict(list)
    clones = defaultdict(list)
    small = defaultdict(list)
    lines = {}
    for file in sorted(files):
        source = analyze(file, Path(file).read_bytes(), files)
        graph[file] = source.edges
        lines[file] = len(source.lines)
        if 0 < lines[file] <= 20:
            small[file.rsplit("/", 1)[0]].append(file)
        for name, score, line in source.functions:
            scores[f"{file}::{name}"].append((score, line))
        for digest, line, size in source.clones:
            clones[digest].append(f"{file}:{line} ({size} tokens)")

    values = {"cyclomatic": {}, "cycle_edges": cyclic_edges(graph),
              "duplicate_bodies": {}, "tiny_files": {}}
    locations = {"cyclomatic": {}, "duplicate_bodies": {}, "tiny_files": small}
    for name, occurrences in scores.items():
        for index, (score, line) in enumerate(sorted(occurrences, reverse=True)):
            key = name if not index else f"{name}#{index + 1}"
            values["cyclomatic"][key] = score
            locations["cyclomatic"][key] = line
    for digest, copies in clones.items():
        if len(copies) > 1:
            values["duplicate_bodies"][digest] = len(copies)
            locations["duplicate_bodies"][digest] = copies
    values["tiny_files"] = {directory: len(paths) for directory, paths in small.items()}
    return {"metrics": values, "locations": locations, "code_lines": lines}


def collect():
    files = set(filter(production, git("ls-files", "-z").split("\0")))
    if not files:
        raise ValueError("No tracked production sources found")
    return {**measure(files), "history": history(files)}


def budgets(metrics):
    return {group: {key: value for key, value in metrics[group].items() if value > limit}
            for group, limit in LIMITS.items()}


def regressions(current, baseline):
    for group, limit in LIMITS.items():
        for key, value in sorted(current[group].items()):
            previous = baseline[group].get(key, limit)
            if value > previous:
                yield group, key, previous, value
