import type { ReactElement } from "react";
import { useOpenDiffInEditor } from "@/components/diff/OpenDiffInEditorContext";
import { PromptReferenceToken } from "@/components/prompt-editor/reference";
import { ConversationLink } from "./ConversationLink";
import { FileReferenceLink } from "./FileReferenceLink";
import type { PromptReferenceLinkData } from "./prompt-reference-href";
import { referenceLinkProps } from "./reference-link-props";

/**
 * A reference of a sent message: the composer's token, opened like any file or
 * conversation link. A command opens nothing.
 */
export function PromptReferenceLink({
  reference,
  label,
  source,
}: PromptReferenceLinkData): ReactElement {
  const openInEditor = useOpenDiffInEditor();
  const token = <PromptReferenceToken reference={reference} label={label} />;
  switch (reference.kind) {
    case "command":
      return <span {...referenceLinkProps(source, "")}>{token}</span>;
    case "file":
      return (
        <FileReferenceLink reference={reference} openInEditor={openInEditor} source={source}>
          {token}
        </FileReferenceLink>
      );
    case "conversation":
      return (
        <ConversationLink featureId={reference.featureId} source={source}>
          {token}
        </ConversationLink>
      );
  }
}
