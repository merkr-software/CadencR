import type { WebContents } from "electron";

import type { BrowserElementSource } from "../../../src/shared/browser-source";
import { conversationWorkingDir } from "./conversation-working-dir";
import { elementSource } from "./element-source";
import { DebuggerScripts } from "./loaded-scripts";
import { parseSourceProbe } from "./probe-schema";
import { ScriptPositions } from "./script-positions";
import type { SourceContext } from "./source-context";
import { within } from "./within";
import { conversationFolder } from "./workspace-file";

const RESOLVE_TIMEOUT_MS = 5000;

/**
 * Finds sources for one element selection on one document. Nothing is read
 * from the page or the service before an element first has a probe, so a page
 * without React or Vue in development costs nothing.
 */
export class SourceSession {
  private context: Promise<SourceContext | null> | null = null;
  private scripts: DebuggerScripts | null = null;
  private closed = false;

  constructor(
    private readonly contents: WebContents,
    private readonly scopeId: number | null,
  ) {}

  /** `null` when there is no certain source: finding none is never an error. */
  async resolve(rawProbe: unknown): Promise<BrowserElementSource | null> {
    if (!rawProbe || this.closed) return null;
    try {
      const probe = parseSourceProbe(rawProbe);
      if (!probe) return null;
      return await within(this.find(probe), RESOLVE_TIMEOUT_MS, null);
    } catch (error) {
      console.warn("[browser] element source lookup failed:", error);
      return null;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.context = null;
    try {
      await this.scripts?.stop();
    } catch (error) {
      // The page is gone, and the debugger session with it.
      console.warn("[browser] element source lookup did not stop cleanly:", error);
    }
  }

  private async find(
    probe: NonNullable<ReturnType<typeof parseSourceProbe>>,
  ): Promise<BrowserElementSource | null> {
    this.context ??= this.open();
    const context = await this.context;
    return context && elementSource(context, probe);
  }

  private async open(): Promise<SourceContext | null> {
    if (this.scopeId === null) return null; // a tab of no conversation has no folder
    const folder = await conversationFolder(await conversationWorkingDir(this.scopeId));
    // The selection may have ended meanwhile: nothing would stop the debugger.
    if (!folder || this.closed) return null;
    this.scripts = DebuggerScripts.of(this.contents);
    await this.scripts.start();
    return { positions: new ScriptPositions(this.scripts, folder.checkout), folder };
  }
}
