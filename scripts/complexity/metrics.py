"""Metrics and budgets share identities independent of file order and line numbers."""
from collections import Counter, defaultdict
import contextlib
from itertools import combinations
from pathlib import Path
import posixpath
import subprocess
import threading

from dependencies import cyclic_edges
from domains import wrong_way_links
from source import analyze, production

LIMITS = {"cyclomatic": 20, "cycle_edges": 0, "domain_links": 0, "duplicate_bodies": 1, "tiny_files": 5}
DIRECTORY = Path("scripts/complexity")
BASELINE = DIRECTORY / "baseline.json"
CYCLES = DIRECTORY / "cycle_edges.txt"
BASELINE_FILES = (BASELINE.as_posix(), CYCLES.as_posix())


def git(*args):
    return subprocess.check_output(["git", *args]).decode()


def empty_history():
    return {"commits": 0, "changes": Counter(), "co_changes": Counter()}


def renames(ref, staged=False):
    """Map each file moved since `ref` to its new path."""
    if batch_check([f"{ref}^{{commit}}"])[f"{ref}^{{commit}}"] is None:
        return {}
    fields = git("diff", *(["--cached"] if staged else []), "--find-renames", "-l0",
                 "--diff-filter=R", "--name-status", "-z", ref).split("\0")
    return dict(zip(fields[1::3], fields[2::3]))


def follow(baseline, moved, files):
    """Hand the allowances of moved files, and of directories they emptied, to their new paths."""
    remaining = set(map(posixpath.dirname, files))
    destinations = defaultdict(Counter)
    for old, new in moved.items():
        if posixpath.dirname(old) not in remaining:
            destinations[posixpath.dirname(old)][posixpath.dirname(new)] += 1

    def directory(path):
        return destinations[path].most_common(1)[0][0] if path in destinations else path

    def function(key):
        file, name = key.split("::", 1)
        return f"{moved.get(file, file)}::{name}"

    def edge(key):
        return " -> ".join(moved.get(file, file) for file in key.split(" -> "))

    paths = {"cyclomatic": function, "cycle_edges": edge, "tiny_files": directory}
    result = {}
    for group, values in baseline.items():
        path = paths.get(group, str)
        result[group] = {}
        for key, value in values.items():
            result[group][path(key)] = max(value, result[group].get(path(key), 0))
    return result


def batch_check(specs):
    """Resolve git object specs in one `git cat-file --batch-check` call."""
    payload = "".join(f"{spec}\n" for spec in specs).encode()
    proc = subprocess.run(
        ["git", "cat-file", "--batch-check"],
        input=payload,
        capture_output=True,
        check=True,
    )
    results = {}
    for spec, line in zip(specs, proc.stdout.decode().splitlines()):
        parts = line.split(" ")
        if len(parts) >= 2 and parts[1] == "missing":
            results[spec] = None
        elif len(parts) == 3:
            results[spec] = (parts[0], parts[1])
        else:
            raise ValueError(f"Unexpected git cat-file --batch-check line for {spec}: {line}")
    return results


def stream_blobs(oids):
    """Stream raw blob bytes for `oids` in order via one `git cat-file --batch` process."""
    ordered = list(oids)
    if not ordered:
        return
    proc = subprocess.Popen(
        ["git", "cat-file", "--batch"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    write_error = []

    def feed():
        try:
            for oid in ordered:
                proc.stdin.write(f"{oid}\n".encode())
            proc.stdin.close()
        except BrokenPipeError:
            pass
        except Exception as exc:
            write_error.append(exc)

    writer = threading.Thread(target=feed, daemon=True)
    writer.start()
    try:
        for oid in ordered:
            header_raw = proc.stdout.readline()
            if not header_raw:
                raise ValueError(f"Truncated git cat-file --batch stream before {oid}")
            header = header_raw.rstrip(b"\r\n").decode()
            parts = header.split(" ")
            if len(parts) != 3 or parts[1] != "blob":
                raise ValueError(f"Unexpected git object for {oid}: {header}")
            size = int(parts[2])
            data = proc.stdout.read(size)
            trailer = proc.stdout.read(1)
            if len(data) != size or trailer != b"\n":
                raise ValueError(f"Truncated git object stream for {oid}")
            yield oid, data
    finally:
        proc.stdout.close()
        writer.join()
        stderr = proc.stderr.read().decode().strip()
        proc.stderr.close()
        status = proc.wait()
    if write_error:
        raise write_error[0]
    if status != 0:
        raise RuntimeError(stderr or f"git cat-file --batch failed (exit {status})")


def _resolve_symlink_oid(path, symlink_oid, all_entries):
    target_bytes = list(stream_blobs([symlink_oid]))[0][1]
    target = posixpath.normpath(posixpath.join(posixpath.dirname(path), target_bytes.decode()))
    if target in all_entries:
        return all_entries[target]
    records = git("ls-files", "-s", "-z", "--", target).split("\0")
    for record in records:
        if not record:
            continue
        meta, entry_path = record.split("\t", 1)
        mode, oid, stage = meta.split(" ")
        if entry_path == target and stage == "0" and mode != "160000":
            return oid
    raise ValueError(f"Staged symlink {path} points to untracked target: {target}")


def staged_entries():
    """Return `(production_oids, baseline_oids)` from the Git index (honoring GIT_INDEX_FILE)."""
    raw = git("ls-files", "-s", "-z", "--", "packages", "plugins/providers", *BASELINE_FILES)
    prod = {}
    symlinks = {}
    baseline = {}
    for record in raw.split("\0"):
        if not record:
            continue
        meta, path = record.split("\t", 1)
        mode, oid, stage = meta.split(" ")
        if mode == "160000":
            continue
        is_baseline = path in BASELINE_FILES
        is_prod = production(path)
        if not (is_prod or is_baseline):
            continue
        if stage != "0":
            raise ValueError(f"Unmerged staged path: {path}")
        if is_baseline:
            baseline[path] = oid
        elif mode == "120000":
            symlinks[path] = oid
        else:
            prod[path] = oid
    for path, sym_oid in symlinks.items():
        prod[path] = _resolve_symlink_oid(path, sym_oid, prod)
    return prod, baseline


def has_head():
    return batch_check(["HEAD^{commit}"])["HEAD^{commit}"] is not None


def history(files, head_exists=None):
    if head_exists is None:
        head_exists = has_head()
    if not head_exists:
        return empty_history()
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


def measure(files, items=None):
    graph = {}
    references = {}
    scores = defaultdict(list)
    clones = defaultdict(list)
    small = defaultdict(list)
    lines = {}
    source_items = items if items is not None else (
        (file, Path(file).read_bytes()) for file in sorted(files)
    )
    for file, data in source_items:
        source = analyze(file, data, files)
        graph[file] = source.edges
        references[file] = source.edges | source.paths
        lines[file] = len(source.lines)
        if 0 < lines[file] <= 20:
            small[file.rsplit("/", 1)[0]].append(file)
        for name, score, line in source.functions:
            scores[f"{file}::{name}"].append((score, line))
        for digest, line, size in source.clones:
            clones[digest].append(f"{file}:{line} ({size} tokens)")

    links = wrong_way_links(references)
    values = {"cyclomatic": {}, "cycle_edges": cyclic_edges(graph),
              "domain_links": {pair: len(found) for pair, found in links.items()},
              "duplicate_bodies": {}, "tiny_files": {}}
    locations = {"cyclomatic": {}, "domain_links": links, "duplicate_bodies": {}, "tiny_files": small}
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


def collect(staged=False, include_history=True):
    staged_baseline = None
    if staged:
        prod_oids, baseline_oids = staged_entries()
        files = set(prod_oids)
    else:
        files = set(filter(production, git("ls-files", "-z").split("\0")))
    if not files:
        raise ValueError("No tracked production sources found")

    if staged:
        ordered_files = sorted(files)
        extra_paths = [p for p in BASELINE_FILES if p in baseline_oids]
        query_oids = [prod_oids[f] for f in ordered_files] + [baseline_oids[p] for p in extra_paths]
        with contextlib.closing(stream_blobs(query_oids)) as stream:
            measured = measure(files, items=((f, next(stream)[1]) for f in ordered_files))
            staged_blobs = {p: next(stream)[1] for p in extra_paths}
            # Drain generator cleanly so the cat-file subprocess closes and checks exit status.
            for _ in stream:
                pass
        staged_baseline = (baseline_oids, staged_blobs)
    else:
        measured = measure(files)

    hist = history(files) if include_history else empty_history()
    report = {**measured, "history": hist}
    return report, staged_baseline


def budgets(metrics):
    return {group: {key: value for key, value in metrics[group].items() if value > limit}
            for group, limit in LIMITS.items()}


def regressions(current, baseline):
    for group, limit in LIMITS.items():
        if group not in baseline:
            continue
        for key, value in sorted(current[group].items()):
            previous = baseline[group].get(key, limit)
            if value > previous:
                yield group, key, previous, value
