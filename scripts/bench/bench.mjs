#!/usr/bin/env node
// Local ADEMark-style bench of a packaged Cadencr build. See scripts/bench/README.md.
//
//   node scripts/bench/bench.mjs build [--ref main] [--force]
//   node scripts/bench/bench.mjs run [--ref main] [--tracks A,B,C] [--tests A1,A5] [--reps n] [--minutes n]
//   node scripts/bench/bench.mjs report <run-dir> [--ademark <dir>]
//   node scripts/bench/bench.mjs heapdiff <start.heapsnapshot> <end.heapsnapshot>
import { parseArgs } from "node:util";
import { buildApp } from "./lib/build.mjs";
import { benchRoot, repoRoot } from "./lib/paths.mjs";

const USAGE =
  "usage: bench.mjs <build|run|report|heapdiff> [options] (see scripts/bench/README.md)";

async function main(argv) {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      ref: { type: "string", default: "main" },
      force: { type: "boolean", default: false },
      tracks: { type: "string", default: "A,B" },
      tests: { type: "string" },
      reps: { type: "string" },
      minutes: { type: "string" },
      ademark: { type: "string" },
      "skip-bare": { type: "boolean", default: false },
    },
  });
  const root = benchRoot();
  if (command === "build") {
    const record = buildApp({ repoRoot, root, ref: values.ref, force: values.force });
    console.log(JSON.stringify(record, null, 2));
    return;
  }
  if (command === "run") {
    const { runBench } = await import("./lib/run.mjs");
    await runBench({ root, options: values });
    return;
  }
  if (command === "report") {
    if (!positionals[0]) throw new Error("usage: bench.mjs report <run-dir> [--ademark <dir>]");
    const { writeReport } = await import("./lib/report.mjs");
    const { resolveAdemark } = await import("./lib/ademark.mjs");
    console.log(writeReport(positionals[0], resolveAdemark(root, values.ademark).dir));
    return;
  }
  if (command === "heapdiff") {
    if (positionals.length !== 2) throw new Error("usage: bench.mjs heapdiff <start> <end>");
    const { heapDiff } = await import("./lib/heap.mjs");
    console.log(heapDiff(positionals[0], positionals[1]));
    return;
  }
  throw new Error(USAGE);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
