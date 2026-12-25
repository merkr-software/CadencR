"""Run from the repository root with python scripts/complexity."""
import argparse
import json
from pathlib import Path
import sys

from metrics import (
    BASELINE,
    CYCLES,
    LIMITS,
    batch_check,
    budgets,
    collect,
    follow,
    regressions,
    renames,
    stream_blobs,
)


def parse_baseline(baseline_text, cycles_text, base=False):
    data = json.loads(baseline_text)
    # A base revision may predate a metric, which then has no budget to compare with.
    expected = {group: limit for group, limit in LIMITS.items() if not base or group in data["limits"]}
    if data["limits"] != expected:
        raise ValueError("Thresholds differ from the reviewed baseline")
    exceptions = {group: data["exceptions"].get(group, {}) for group in data["limits"]}
    return {**exceptions, "cycle_edges": dict.fromkeys(cycles_text.splitlines(), 1)}


def read_working_baseline():
    return parse_baseline(BASELINE.read_text(), CYCLES.read_text())


def read_staged_baseline(staged_baseline):
    _, blobs = staged_baseline
    base_key, cycles_key = BASELINE.as_posix(), CYCLES.as_posix()
    for key in (base_key, cycles_key):
        if key not in blobs:
            raise ValueError(f"Missing staged baseline file: {key}")
    return parse_baseline(blobs[base_key].decode(), blobs[cycles_key].decode())


def read_base_baseline(ref, staged_oids=None):
    """Return base ref's baseline, or None when base predates it, is unborn HEAD, or matches staged OIDs."""
    commit_spec = f"{ref}^{{commit}}"
    base_spec = f"{ref}:{BASELINE.as_posix()}"
    cycles_spec = f"{ref}:{CYCLES.as_posix()}"
    info = batch_check([commit_spec, base_spec, cycles_spec])
    if info[commit_spec] is None:
        if ref == "HEAD":
            return None
        raise ValueError(f"Base revision not found: {ref}")
    if info[base_spec] is None:
        return None
    if info[cycles_spec] is None:
        raise ValueError(f"Missing {CYCLES.as_posix()} in base revision {ref}")
    base_oid, cycles_oid = info[base_spec][0], info[cycles_spec][0]
    if (
        staged_oids is not None
        and staged_oids.get(BASELINE.as_posix()) == base_oid
        and staged_oids.get(CYCLES.as_posix()) == cycles_oid
    ):
        return None
    blobs = [data for _, data in stream_blobs([base_oid, cycles_oid])]
    return parse_baseline(blobs[0].decode(), blobs[1].decode(), base=True)


def write_baseline(allowed):
    exceptions = {key: values for key, values in allowed.items() if key != "cycle_edges"}
    data = {"limits": LIMITS, "exceptions": exceptions}
    BASELINE.write_text(json.dumps(data, sort_keys=True, indent=2) + "\n")
    CYCLES.write_text("".join(f"{key}\n" for key in sorted(allowed["cycle_edges"])))


def describe(report, group, key):
    location = report["locations"].get(group, {}).get(key)
    if group == "cyclomatic" and location:
        file, name = key.split("::", 1)
        return f"{file}:{location} {name}"
    if group == "duplicate_bodies" and location:
        return ", ".join(location)
    if group == "domain_links" and location:
        return "\n    ".join([key, *location])
    return key


def summary(report):
    history = report["history"]
    metrics = report["metrics"]
    print(f'{len(report["code_lines"])} files, {len(metrics["cyclomatic"])} functions, '
          f'{history["commits"]} non-merge commits')
    for group, values in {**metrics, "changes": history["changes"],
                          "co_changes": history["co_changes"]}.items():
        count = sum(value > LIMITS.get(group, 0) for value in values.values())
        label = f" above {LIMITS[group]}" if group in LIMITS else ""
        print(f"\n{group}: {count}{label}")
        for key in sorted(values, key=lambda item: (-values[item], item))[:10]:
            print(f"  {values[key]:4}  {describe(report, group, key)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="reject structural regressions")
    mode.add_argument("--tighten", action="store_true", help="retire unused exceptions")
    parser.add_argument("--staged", action="store_true",
                        help="measure staged index contents and baseline instead of working tree")
    parser.add_argument("--quiet", action="store_true",
                        help="print only a concise status line unless regressions are found")
    parser.add_argument("--base", help="also prevent relaxing the PR base's budgets")
    parser.add_argument("--json", type=Path, help="write the full machine-readable report")
    args = parser.parse_args()
    if args.base and not args.check:
        parser.error("--base requires --check")
    if args.staged and args.tighten:
        parser.error("--staged cannot be used with --tighten")

    report, staged_baseline = collect(
        staged=args.staged,
        include_history=not args.quiet or bool(args.json),
    )
    if not args.quiet:
        summary(report)
    if args.json:
        args.json.write_text(json.dumps(report, sort_keys=True, indent=2) + "\n")
    if not (args.check or args.tighten):
        if args.quiet:
            print(f'complexity: {len(report["code_lines"])} files, '
                  f'{len(report["metrics"]["cyclomatic"])} functions')
        return 0

    allowed = read_staged_baseline(staged_baseline) if args.staged else read_working_baseline()
    if args.tighten:
        allowed = follow(allowed, renames("HEAD"), report["code_lines"])
    current = budgets(report["metrics"])
    failures = list(regressions(current, allowed))
    if args.base:
        staged_oids = staged_baseline[0] if staged_baseline else None
        base_allowed = read_base_baseline(args.base, staged_oids=staged_oids)
        if base_allowed is not None:
            base_allowed = follow(
                base_allowed, renames(args.base, staged=args.staged), report["code_lines"])
            failures.extend(regressions(allowed, base_allowed))
    for group, key, old, new in failures:
        print(f"{group} grew from {old} to {new}: {describe(report, group, key)}", file=sys.stderr)
    if failures:
        return 1
    if args.tighten:
        write_baseline(current)
    if args.quiet:
        hint = (
            " (run `pnpm run check:complexity -- --tighten` to retire unused allowances)"
            if not args.tighten and current != allowed
            else ""
        )
        print(f'complexity: {len(report["code_lines"])} files, '
              f'{len(report["metrics"]["cyclomatic"])} functions ok{hint}')
    elif not args.tighten and current != allowed:
        print("\nRun with --tighten to retire unused allowances.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
