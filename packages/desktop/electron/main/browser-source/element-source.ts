import type { BrowserElementSource } from "../../../src/shared/browser-source";
import type { SourceProbe } from "./probe-schema";
import type { ElementOrigins, SourceContext } from "./source-context";

/** The parsers are only loaded once an element needs them, not at launch. */
async function originsOf(context: SourceContext, probe: SourceProbe): Promise<ElementOrigins> {
  if (probe.framework === "react") {
    const { reactOrigins } = await import("./react-source");
    return reactOrigins(context, probe);
  }
  const { vueOrigins } = await import("./vue-source");
  return vueOrigins(context, probe);
}

/** Where an element is written, or `null`: nothing is ever guessed. */
export async function elementSource(
  context: SourceContext,
  probe: SourceProbe,
): Promise<BrowserElementSource | null> {
  const { framework, component, outer, own, owners } = await originsOf(context, probe);
  if (own.kind === "unknown") return null;
  if (own.kind === "elsewhere") {
    // The first code of the project that leads to it.
    for (const owner of owners) {
      const origin = await owner.origin();
      if (origin.kind === "unknown") return null;
      if (origin.kind === "elsewhere") continue;
      const usage = origin.location;
      return { framework, component: owner.component, usage, primary: "usage" };
    }
    return null;
  }
  const element = own.location;
  const owner = owners.at(0);
  const used = owner?.given ? await owner.origin() : null;
  if (used?.kind !== "found") return { framework, component, element, primary: "element" };
  const usage = used.location;
  return { framework, component, element, usage, primary: outer ? "usage" : "element" };
}
