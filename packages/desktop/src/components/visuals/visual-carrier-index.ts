import { createContext, useContext, useMemo } from "react";
import type { ToolResults } from "@/lib/tool-results";
import {
  EMPTY_VISUAL_CARRIER_INDEX,
  indexVisualCarriers,
  visualCarrierIndexKey,
  type VisualCarrierIndex,
} from "@/lib/visual-artifact";
import type { AgentBlockData } from "@/types/agent-block";

/**
 * The stream's visual calls that do not draw their visual in full. Only a
 * visual's card reads it, so a new version re-renders those cards and no other
 * row. Outside a stream or a side conversation (a peek) every version draws.
 */
const VisualCarrierIndexContext = createContext<VisualCarrierIndex>(EMPTY_VISUAL_CARRIER_INDEX);

export const VisualCarrierIndexProvider = VisualCarrierIndexContext.Provider;

/**
 * The stream's visual call index, rebuilt with the stream but keeping its
 * identity until an entry changes (a version lands, a call fails), so the
 * rows' spacing and the cards it feeds stay put while text streams.
 */
export function useVisualCarrierIndex(
  blocks: readonly AgentBlockData[],
  results: ToolResults,
): VisualCarrierIndex {
  const index = useMemo(() => indexVisualCarriers(blocks, results), [blocks, results]);
  const key = visualCarrierIndexKey(index);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a rebuilt index with the same entries keeps the old identity
  return useMemo(() => index, [key]);
}

/** The index of the stream being rendered (empty outside one). */
export function useStreamVisualCarrierIndex(): VisualCarrierIndex {
  return useContext(VisualCarrierIndexContext);
}

/** Whether a later call made a newer version of this call's visual. */
export function useIsSupersededVisual(toolUseId: string | undefined): boolean {
  const index = useStreamVisualCarrierIndex();
  return toolUseId !== undefined && index.get(toolUseId) === "superseded";
}
