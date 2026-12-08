// Track B for CadencR: one app session behind the capture proxy, then for
// each repetition a new conversation in the arena and the task prompt, as a
// user sends it. B2 is the anatomy of B1's first main request.
import { mkdirSync } from "node:fs";
import { measureAnatomy } from "./anatomy.mjs";
import {
  endSession,
  newSession,
  openNewThread,
  prepareSession,
  sendPrompt,
  startSession,
} from "./cadencr.mjs";
import { log } from "./log.mjs";
import { startProxy } from "./proxy.mjs";
import { PINNED, PROMPT_TASKS, bodyReader, loadPrompt, runPromptRep } from "./track-b.mjs";

/** The first main-thread request body of the first sound B1 repetition, for B2. */
function firstMainBody(reps, dir) {
  const sound = reps.find((rep) => rep.invalid === null);
  const row = sound?.rows
    .filter((entry) => entry.main)
    .sort((a, b) => a.t_request - b.t_request)[0];
  return row ? bodyReader(dir)(row) : null;
}

/** Track B on the bench app: `{ B1: [rep...], B3: [rep...], B2 }`. */
export async function appTokens({
  root,
  native,
  build,
  ademark,
  tests,
  reps,
  dir,
  certs,
  token,
  prices,
}) {
  mkdirSync(dir, { recursive: true });
  const proxy = await startProxy({ dir, mode: "capture", certs });
  const session = newSession({
    root,
    ademark,
    name: "cadencr-B",
    envExtra: {
      CLAUDE_CODE_OAUTH_TOKEN: token,
      HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`,
      NODE_EXTRA_CA_CERTS: certs.ca,
      NODE_USE_SYSTEM_CA: "1",
    },
  });
  const results = { session: {} };
  try {
    await startSession({ native, build, session });
    await prepareSession(session, { seed: true, native });
    results.session = { model: session.model, window: session.window, db: session.dbPath };
    const driver = {
      newThread: () => openNewThread(session.page, session.project.id),
      send: (prompt) => sendPrompt(session.page, prompt),
    };
    for (const test of tests.filter((name) => PROMPT_TASKS[name])) {
      const task = PROMPT_TASKS[test];
      const prompt = loadPrompt(ademark.dir, task.id);
      results[test] = [];
      for (let rep = 1; rep <= (reps ?? task.reps); rep += 1) {
        log(`cadencr ${test} rep ${rep}`);
        results[test].push(
          await runPromptRep({ driver, proxy, dir, prompt, capS: task.capS, prices }),
        );
      }
    }
    if (results.B1 && tests.includes("B2")) {
      const body = firstMainBody(results.B1, dir);
      results.B2 = body
        ? await measureAnatomy({
            body,
            prompt: loadPrompt(ademark.dir, PROMPT_TASKS.B1.id),
            model: PINNED.model,
            token,
          })
        : { invalid: "no valid B1 repetition" };
    }
  } finally {
    await endSession({ native, build, session });
    await proxy.stop();
  }
  return results;
}
