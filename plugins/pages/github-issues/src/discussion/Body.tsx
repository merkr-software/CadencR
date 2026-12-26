import { createContext, use, useCallback, useMemo, type ReactElement } from "react";
import { Markdown } from "@cadencr/tab-kit/markdown";

import { linkReferences, OpenReference } from "@/lib/references";
import { useOpenLink } from "@/lib/useAct";

/** What the text being read belongs to. */
export interface Source {
  repositoryUrl: string;
  /** Cadencr fetches its images: a page reaches no network. */
  loadImage: (src: string) => Promise<Blob>;
}

export const SourceContext = createContext<Source | null>(null);

/** What someone wrote on GitHub. */
export function Body({ text, className }: { text: string; className?: string }): ReactElement {
  const openLink = useOpenLink();
  const openReference = use(OpenReference);
  const source = use(SourceContext);
  const content = useMemo(
    () => (source ? linkReferences(text, source.repositoryUrl) : text),
    [source, text],
  );
  const open = useCallback(
    (url: string) => {
      if (!openReference(url)) openLink(url);
    },
    [openLink, openReference],
  );
  return (
    <Markdown
      lineBreaks
      content={content}
      onOpenLink={open}
      loadImage={source?.loadImage}
      className={className}
    />
  );
}
