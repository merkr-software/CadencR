import type { PromptReferenceOptions } from "@/components/prompt-editor/prompt-syntax";
import { useProjectName } from "@/hooks/useProjectColor";
import { usePromptCommandMatcher } from "@/hooks/usePromptCommandMatcher";
import { useComposerContext } from "./ComposerContext";

/** What drawing a stored prompt's references beside this composer takes. */
export function usePromptReading(): PromptReferenceOptions & { currentProject?: string } {
  const { wsSessionId, projectId } = useComposerContext();
  return {
    isCommand: usePromptCommandMatcher(wsSessionId),
    currentProject: useProjectName(projectId),
  };
}
