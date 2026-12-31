import { useEffect, useState } from "react";
import type { Usage } from "@/lib/process-usage";

export interface ResourceSample extends Usage {
  at: number;
}

/** How far back the curves go. */
export const HISTORY_MS = 3 * 60_000;

/**
 * Each conversation's last minutes, for as long as the app runs: only what was
 * measured while something showed it, so a curve can have holes.
 */
const histories = new Map<number, readonly ResourceSample[]>();

const NO_SAMPLES: readonly ResourceSample[] = [];

function recent(samples: readonly ResourceSample[], now: number): readonly ResourceSample[] {
  return samples.filter((sample) => now - sample.at <= HISTORY_MS);
}

/** The samples of the last minutes, `usage` (measured at `at`) included. */
export function useResourceHistory(
  featureId: number,
  usage: Usage | null,
  at: number,
): readonly ResourceSample[] {
  const [samples, setSamples] = useState(() =>
    recent(histories.get(featureId) ?? NO_SAMPLES, Date.now()),
  );
  const cpu = usage?.cpu_percent;
  const memory = usage?.memory_bytes;
  useEffect(() => {
    if (cpu === undefined || memory === undefined || at === 0) return;
    const known = histories.get(featureId) ?? NO_SAMPLES;
    if (known.at(-1)?.at === at) return;
    const next = [...recent(known, at), { at, cpu_percent: cpu, memory_bytes: memory }];
    histories.set(featureId, next);
    setSamples(next);
  }, [at, cpu, featureId, memory]);
  return samples;
}
