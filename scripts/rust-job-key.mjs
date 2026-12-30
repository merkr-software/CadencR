#!/usr/bin/env node
// Prints the key under which ci.yml records that its Rust job passed, as a step
// output (`key=…`). It stands for everything the job reads: the files of the
// `rustJob` rule (pre-commit-inputs.mjs), Node and the runner's image. A run
// that finds the key already recorded has nothing left to check.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { checkKey, inputsId, snapshot } from "./passed-checks.mjs";

/** `env` names the image: GitHub's runners set both variables. */
export function rustJobKey(files, { ImageOS = "", ImageVersion = "" }) {
  return `rust-job-passed-${checkKey(inputsId(files, "rustJob"), `${ImageOS} ${ImageVersion}`)}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = dirname(import.meta.dirname);
  console.log(`key=${rustJobKey(snapshot(root), process.env)}`);
}
