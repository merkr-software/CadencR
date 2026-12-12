"""Run from the repository root with python scripts/complexity."""
import argparse
import json
from pathlib import Path
import sys

from metrics import LIMITS, budgets, collect, git, regressions

DIRECTORY = Path("scripts/complexity")
BASELINE = DIRECTORY / "baseline.json"
CYCLES = DIRECTORY / "cycle_edges.txt"


def read_baseline(ref=None):
    def read(path):
        return git("show", f"{ref}:{path}") if ref else path.read_text()

    data = json.loads(read(BASELINE))
    if data["limits"] != LIMITS:
        raise ValueError("Thresholds differ from the reviewed baseline")
    return {**data["exceptions"], "cycle_edges": dict.fromkeys(read(CYCLES).splitlines(), 1)}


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
    parser.add_argument("--base", help="also prevent relaxing the PR base's budgets")
    parser.add_argument("--json", type=Path, help="write the full machine-readable report")
    args = parser.parse_args()
    if args.base and not args.check:
        parser.error("--base requires --check")

    report = collect()
    summary(report)
    if args.json:
        args.json.write_text(json.dumps(report, sort_keys=True, indent=2) + "\n")
    if not (args.check or args.tighten):
        return 0

    allowed = read_baseline()
    current = budgets(report["metrics"])
    failures = list(regressions(current, allowed))
    # During rollout the base may predate the analyzer.
    if args.base and git("ls-tree", "--name-only", args.base, "--", str(BASELINE)):
        failures.extend(regressions(allowed, read_baseline(args.base)))
    for group, key, old, new in failures:
        print(f"{group} grew from {old} to {new}: {describe(report, group, key)}", file=sys.stderr)
    if failures:
        return 1
    if args.tighten:
        write_baseline(current)
    elif current != allowed:
        print("\nRun with --tighten to retire unused allowances.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
