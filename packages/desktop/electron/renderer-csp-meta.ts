import type { Plugin } from "vite";
import { rendererCsp, type RendererCspDevelopmentEndpoints } from "./main/csp";

const APP_PAGE = "index.html";
/** The page the service's remote listener serves (`packages/service/src/api/remote_spa.rs`). */
const REMOTE_PAGE = "remote.html";
const CSP_META = /[ \t]*<meta http-equiv="Content-Security-Policy"[^>]*>\n?/g;

/**
 * Puts the desktop's policy in every page as a `<meta>` tag: Electron loads
 * them from `file:`, which has no response headers of its own.
 *
 * A browser enforces such a tag on top of the response's policy, and this one
 * names the desktop's loopback service. The remote listener sends its own
 * policy, for its own origin, so the build also writes `remote.html`: the app
 * page without the tag. With it, a phone could neither frame `/visual-frame`
 * nor reach the paired machines.
 */
export function rendererCspMetaPlugin(
  isProduction: boolean,
  developmentEndpoints: RendererCspDevelopmentEndpoints,
): Plugin {
  return {
    name: "cadencr-csp-meta",
    transformIndexHtml: () => [
      {
        tag: "meta",
        attrs: {
          "http-equiv": "Content-Security-Policy",
          content: rendererCsp(isProduction, developmentEndpoints),
        },
        injectTo: "head",
      },
    ],
    generateBundle: {
      // Vite writes the pages into the bundle in its own `generateBundle`.
      order: "post",
      handler(_options, bundle) {
        const page = bundle[APP_PAGE];
        if (page?.type !== "asset") return;
        const html = String(page.source);
        const tags = html.match(CSP_META)?.length ?? 0;
        if (tags !== 1) this.error(`expected one CSP tag in ${APP_PAGE}, found ${tags}`);
        this.emitFile({
          type: "asset",
          fileName: REMOTE_PAGE,
          source: html.replace(CSP_META, ""),
        });
      },
    },
  };
}
