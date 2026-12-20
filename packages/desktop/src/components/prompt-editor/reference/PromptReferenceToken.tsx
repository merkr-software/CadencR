import { memo, type ReactElement } from "react";
import { useFeatureProjectId } from "@/hooks/useFeatureProjectId";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useMachineScope } from "@/lib/mesh/machine-scope";
import type { ConversationReference, PromptReference } from "../prompt-syntax";
import {
  promptReferenceAccessibleName,
  promptReferenceLook,
  type PromptReferenceProject,
} from "./prompt-reference-look";
import { usePromptReferenceProject } from "./usePromptReferenceProject";

interface TokenProps {
  reference: PromptReference;
  /** The short name, from `promptReferenceLabels` over the whole prompt. */
  label: string;
}

/** A reference of a stored prompt, drawn as the composer draws it. */
export const PromptReferenceToken = memo(function PromptReferenceToken(
  props: TokenProps,
): ReactElement {
  // A conversation shown from another machine carries that machine's ids.
  const isElsewhere = useMachineScope() !== null;
  const { reference } = props;
  return reference.kind === "conversation" && !isElsewhere ? (
    <ConversationToken {...props} reference={reference} />
  ) : (
    <TokenElement {...props} project={null} />
  );
});

function ConversationToken(props: TokenProps & { reference: ConversationReference }): ReactElement {
  const projectId = useFeatureProjectId(props.reference.featureId);
  return projectId === null ? (
    <TokenElement {...props} project={null} />
  ) : (
    <ProjectToken {...props} projectId={projectId} />
  );
}

function ProjectToken({ projectId, ...props }: TokenProps & { projectId: number }): ReactElement {
  return <TokenElement {...props} project={usePromptReferenceProject(projectId)} />;
}

function TokenElement({
  reference,
  label,
  project,
}: TokenProps & { project: PromptReferenceProject | null }): ReactElement {
  const { t } = useUiTranslation();
  const { className, title, data, style } = promptReferenceLook(reference, project);
  return (
    <span
      // A bare span cannot carry an accessible name.
      role="img"
      {...data}
      className={className}
      title={title}
      style={style}
      aria-label={promptReferenceAccessibleName(reference, t)}
    >
      {label}
    </span>
  );
}
