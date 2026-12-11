import { constants, chmodSync, copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function installProviders(layout) {
  for (const name of ["fake_codex_stop.py", "provider_gate.py"]) {
    copyFileSync(
      new URL("../../packages/service/tests/fixtures/" + name, import.meta.url),
      join(layout.bin, name),
      constants.COPYFILE_EXCL,
    );
  }
  for (const cli of ["codex", "claude"]) {
    const target = join(layout.bin, cli);
    copyFileSync(new URL("provider.py", import.meta.url), target, constants.COPYFILE_EXCL);
    chmodSync(target, 0o700);
  }
  writeFileSync(join(layout.bin, "events.jsonl"), "", { flag: "wx" });
  writeFileSync(
    join(layout.settings, "settings.json"),
    JSON.stringify({
      ui_language: "en",
      ui_language_initialized: true,
      codex_cli_path: join(layout.bin, "codex"),
      claude_cli_path: join(layout.bin, "claude"),
      agent_runtime_session: "codex_cli",
      agent_runtime_auto_name: "codex_cli",
      model_session: "qa-model",
      model_auto_name: "qa-model",
    }),
    { flag: "wx" },
  );
}
