import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $getNodeByKey, type LexicalEditor, type NodeKey } from "lexical";
import { featureProjectIdQueryOptions } from "@/hooks/useFeatureProjectId";
import {
  $isConversationReferenceNode,
  ConversationReferenceNode,
} from "../nodes/ConversationReferenceNode";
import { setPromptReferenceProject, usePromptReferenceProject } from "../reference";

interface MountedReference {
  featureId: number;
  /**
   * Editor-wide counter value of the node's last `created`/`updated` mutation.
   * Lexical gives a node a new element when undo/redo restores it or its parent
   * is re-created, and reports it as a mutation, so a new value means "paint the
   * badge again". Monotonic, so a key destroyed and recreated within one React
   * batch still reads as changed.
   */
  revision: number;
}

interface ProjectReferences {
  projectId: number;
  /** Node keys of this project's tokens, space-separated: a stable effect dependency. */
  nodeKeys: string;
  /** Highest revision among them: grows whenever any of them is (re)created. */
  revision: number;
}

/**
 * Gives each `@@` token the glyph of its project (logo, else color dot) once the
 * conversation's project is known. Tokens are grouped by project, so a project's
 * logo is resolved once for all of them.
 */
export function ConversationReferenceBadgesPlugin(): ReactNode {
  const [editor] = useLexicalComposerContext();
  const references = useMountedReferences(editor);
  const groups = useProjectReferences(references);
  return groups.map((group) => (
    <ProjectBadgeStyle key={group.projectId} editor={editor} {...group} />
  ));
}

function useMountedReferences(editor: LexicalEditor): ReadonlyMap<NodeKey, MountedReference> {
  const [references, setReferences] = useState<ReadonlyMap<NodeKey, MountedReference>>(
    () => new Map(),
  );
  const revisionRef = useRef(0);
  useEffect(
    () =>
      editor.registerMutationListener(ConversationReferenceNode, (mutations) => {
        const changes = new Map<NodeKey, MountedReference | null>();
        editor.getEditorState().read(() => {
          for (const [nodeKey, mutation] of mutations) {
            const node = mutation === "destroyed" ? null : $getNodeByKey(nodeKey);
            changes.set(
              nodeKey,
              $isConversationReferenceNode(node)
                ? { featureId: node.getFeatureId(), revision: ++revisionRef.current }
                : null,
            );
          }
        });
        setReferences((current) => {
          const next = new Map(current);
          for (const [nodeKey, reference] of changes) {
            if (reference === null) next.delete(nodeKey);
            else next.set(nodeKey, reference);
          }
          return next;
        });
      }),
    [editor],
  );
  return references;
}

/** Module-level, so `useQueries` keeps the same array while no result changes. */
function projectIdsOf(results: { data: number | undefined }[]): (number | null)[] {
  return results.map((result) => result.data ?? null);
}

function useProjectReferences(
  references: ReadonlyMap<NodeKey, MountedReference>,
): ProjectReferences[] {
  const queryClient = useQueryClient();
  const featureIds = useMemo(
    () => [...new Set(Array.from(references.values(), (reference) => reference.featureId))],
    [references],
  );
  const projectIds = useQueries({
    queries: featureIds.map((featureId) => featureProjectIdQueryOptions(queryClient, featureId)),
    combine: projectIdsOf,
  });
  return useMemo(() => {
    const projectByFeature = new Map(
      featureIds.map((featureId, index) => [featureId, projectIds[index]]),
    );
    const groups = new Map<number, { nodeKeys: NodeKey[]; revision: number }>();
    for (const [nodeKey, reference] of references) {
      const projectId = projectByFeature.get(reference.featureId);
      if (projectId == null) continue;
      const group = groups.get(projectId) ?? { nodeKeys: [], revision: 0 };
      group.nodeKeys.push(nodeKey);
      group.revision = Math.max(group.revision, reference.revision);
      groups.set(projectId, group);
    }
    return Array.from(groups, ([projectId, group]) => ({
      projectId,
      nodeKeys: group.nodeKeys.join(" "),
      revision: group.revision,
    }));
  }, [featureIds, projectIds, references]);
}

const ProjectBadgeStyle = memo(function ProjectBadgeStyle({
  editor,
  projectId,
  nodeKeys,
  revision,
}: ProjectReferences & { editor: LexicalEditor }): null {
  const project = usePromptReferenceProject(projectId);
  useLayoutEffect(() => {
    const elements = nodeKeys
      .split(" ")
      .map((nodeKey) => editor.getElementByKey(nodeKey))
      .filter((element): element is HTMLElement => element !== null);
    for (const element of elements) setPromptReferenceProject(element, project);
    return () => {
      for (const element of elements) setPromptReferenceProject(element, null);
    };
  }, [editor, nodeKeys, project, revision]);
  return null;
});
