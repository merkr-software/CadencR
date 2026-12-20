import { useState, type ReactElement, type ReactNode } from "react";
import { Loader2Icon } from "lucide-react";
import type { LinkRouting } from "@/components/links/LinkRoutingContext";
import { ProjectBadge } from "@/components/ProjectBadge";
import { useFeatureProjectId } from "@/hooks/useFeatureProjectId";
import { useUiTranslation } from "@/lib/i18n/ui";
import { CONVERSATION_LINK_CLASS, referenceLinkProps } from "./reference-link-props";

/**
 * A link to a conversation of this machine. `source` makes it a prompt's
 * reference: `children` is then the token, which carries its own project glyph.
 */
export function ConversationReferenceLink({
  featureId,
  href,
  routing,
  source,
  children,
}: {
  featureId: number;
  href: string;
  routing: LinkRouting | null;
  source?: string;
  children: ReactNode;
}): ReactElement {
  const { t } = useUiTranslation();
  const [isOpening, setIsOpening] = useState(false);
  return (
    <>
      {source === undefined && <ConversationProjectBadge featureId={featureId} />}
      <a
        href={href}
        aria-busy={isOpening}
        {...referenceLinkProps(source, CONVERSATION_LINK_CLASS)}
        onClick={(event) => {
          event.preventDefault();
          if (!routing || isOpening) return;
          setIsOpening(true);
          void routing.activateConversation(featureId).finally(() => setIsOpening(false));
        }}
      >
        {children}
        {isOpening && (
          <Loader2Icon
            className="ml-1 inline size-3 animate-spin"
            aria-label={t(
              "conversation.stream.markdownLink.openingConversation",
              "Opening conversation",
            )}
          />
        )}
      </a>
    </>
  );
}

/**
 * The referenced conversation's project, so a link to another project reads
 * at a glance. It sits before the link, not inside it: copying a selection as
 * Markdown walks the link's children, and the label must still start with `@@`
 * for the copy to parse back into a reference. The word joiner keeps the badge
 * on the label's first line.
 */
function ConversationProjectBadge({ featureId }: { featureId: number }): ReactElement | null {
  const projectId = useFeatureProjectId(featureId);
  if (projectId === null) return null;
  return (
    <span aria-hidden className="select-none">
      <ProjectBadge
        projectId={projectId}
        size="xs"
        className="mr-1 inline-block align-[-0.1em] [&:not(img)]:align-[0.05em]"
      />
      {"\u2060"}
    </span>
  );
}
