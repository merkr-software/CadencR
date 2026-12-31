import type { ReactElement, ReactNode } from "react";
import { toast } from "@/lib/toast";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useOpenScopedFeature } from "@/hooks/useScopedFeature";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { CONVERSATION_LINK_CLASS, referenceLinkProps } from "./reference-link-props";

/**
 * An `@@` conversation link in a conversation shown from another machine: the
 * id is that machine's, so it opens there, found by its uuid in that
 * machine's list. Its project badge is left out (that machine's project ids
 * are not this one's).
 */
export function MachineConversationLink({
  nodeId,
  featureId,
  href,
  source,
  children,
}: {
  nodeId: string;
  featureId: number;
  href: string;
  /** Set for a reference of a prompt: `children` is then its token. */
  source?: string;
  children: ReactNode;
}): ReactElement {
  const { t } = useUiTranslation();
  // Under the conversation's machine scope: opens there once its list names it.
  const open = useOpenScopedFeature(featureId, undefined);
  const machineName = useMachineRegistryStore((state) => machineDisplayName(state, nodeId));
  return (
    <a
      href={href}
      data-machine-id={nodeId}
      {...referenceLinkProps(source, CONVERSATION_LINK_CLASS)}
      onClick={(event) => {
        event.preventDefault();
        if (open) {
          open();
          return;
        }
        toast.error(
          t(
            "mesh.conversation.linkNotListed",
            "Couldn't open this conversation: {{machine}} doesn't list it (archived, or not loaded yet)",
            { machine: machineName },
          ),
        );
      }}
    >
      {children}
    </a>
  );
}
