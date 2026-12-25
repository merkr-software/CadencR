// What scripts/rust-tests.mjs runs: Cargo builds the test binaries, then hands
// each one to record.sh, which leaves the exact command, directory and
// environment `cargo test` would have used.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const recorder = join(dirname(fileURLToPath(import.meta.url)), "record.sh");
export const RECORDS_VAR = "CADENCR_RUST_TEST_RECORDS";
const TIMES_FILE = ".cadencr-rust-test-times.json";
// Set by the recorder's own shell, not by Cargo.
const SHELL_VARS = ["_", "PWD", "OLDPWD", "SHLVL", RECORDS_VAR];

/** `cargo test` arguments that build every test binary. Doctests run apart. */
export const buildArguments = () => ["test", "--workspace", "--tests", "--no-run"];

/** The same selection, each binary handed to record.sh with `testArgs` instead of run. */
export function recordArguments(testArgs = []) {
  return [
    "test",
    "--workspace",
    "--tests",
    "--message-format=json",
    "--config",
    `target.'cfg(all())'.runner=[${JSON.stringify(recorder)}]`,
    "--",
    ...testArgs,
  ];
}

const nulSeparated = (path) => readFileSync(path, "utf8").split("\0").filter(Boolean);

/** Cargo's target kind per test executable, from its JSON messages. Pure. */
export function targetsByExecutable(messages) {
  const targets = new Map();
  for (const line of messages.split("\n")) {
    if (!line.startsWith("{")) continue;
    const { reason, executable, profile, target } = JSON.parse(line);
    if (reason !== "compiler-artifact" || !executable || !profile.test) continue;
    targets.set(executable, { name: target.name, kind: target.kind[0] });
  }
  return targets;
}

/** The option that selects `target` in a `cargo test` command. Pure. */
function targetOption({ name, kind }) {
  if (kind === "test" || kind === "bin" || kind === "example") return `--${kind} ${name}`;
  return "--lib";
}

/** Every recorded binary, ready to spawn. `outer` is the environment before the recorder's shell. */
export function readRecords(directory, targets, outer) {
  return readdirSync(directory).map((id) => {
    const entry = join(directory, id);
    const [executable, ...args] = nulSeparated(join(entry, "args"));
    const env = Object.fromEntries(
      nulSeparated(join(entry, "env")).map((pair) => {
        const split = pair.indexOf("=");
        return [pair.slice(0, split), pair.slice(split + 1)];
      }),
    );
    for (const key of SHELL_VARS) {
      if (key !== RECORDS_VAR && outer[key] !== undefined) env[key] = outer[key];
      else delete env[key];
    }
    const target = targets.get(executable) ?? { name: basename(executable), kind: "lib" };
    const crate = env.CARGO_PKG_NAME;
    return {
      name: target.kind === "test" ? `${crate}/${target.name}` : crate,
      command: [executable, ...args],
      cwd: readFileSync(join(entry, "cwd"), "utf8").replace(/\n$/, ""),
      env,
      rerun: `pnpm rust -- test -p ${crate} ${targetOption(target)}`,
    };
  });
}

/** Longest first by the previous run, so no long binary starts last; new ones lead. Pure. */
export function longestFirst(binaries, times) {
  const time = ({ name }) => times[name] ?? Number.POSITIVE_INFINITY;
  return binaries.toSorted((a, b) => {
    const [left, right] = [time(a), time(b)];
    return left === right ? a.name.localeCompare(b.name) : right - left;
  });
}

/** Durations of the previous run in this target directory; none on a first run. */
export function readTimes(targetDir) {
  try {
    return JSON.parse(readFileSync(join(targetDir, TIMES_FILE), "utf8"));
  } catch (error) {
    // Missing on a first run, or cut short by an interrupted write: only the order depends on it.
    if (error.code === "ENOENT" || error instanceof SyntaxError) return {};
    throw error;
  }
}

export function writeTimes(targetDir, results) {
  mkdirSync(targetDir, { recursive: true });
  const times = Object.fromEntries(results.map(({ name, seconds }) => [name, seconds]));
  writeFileSync(join(targetDir, TIMES_FILE), JSON.stringify(times));
}
