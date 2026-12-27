import { create } from "zustand";
import type { CloneError } from "@/api/generated";
import type { CloneFailureText } from "@/lib/project-clone";
import type { StartPhase } from "@/lib/mesh/start-on-machine";

/**
 * Where a new conversation's first prompt runs: a machine of the mesh, or
 * `auto`, resolved by `POST /api/mesh/placement` when the picker opens and
 * again when the prompt is sent.
 */
export type LaunchTarget = { kind: "machine"; nodeId: string } | { kind: "auto" };

/** A start on another machine: running, or failed (its card stays until retried or dismissed). */
export type LaunchStart =
  | {
      status: "running";
      nodeId: string;
      machineName: string;
      phase: StartPhase;
      /** A cancel was asked; the clone has not reported it stopped yet. */
      cancelling: boolean;
    }
  | {
      status: "failed";
      nodeId: string;
      machineName: string;
      error: CloneError;
      text?: CloneFailureText;
      /** The project's remote host, for the card's hints. */
      host: string;
    };

interface LaunchMachineState {
  /** Local conversation id → its chosen target; absent: Auto when the project has a preferred machine, else this machine. */
  targets: Readonly<Record<number, LaunchTarget>>;
  /** Local conversation id → its start on another machine. */
  starts: Readonly<Record<number, LaunchStart>>;
}

/**
 * The machine picked in a new conversation's composer and the start it runs
 * there, by this machine's conversation id. Client-side choices only: what
 * runs on a machine is read from that machine.
 */
export const useLaunchMachineStore = create<LaunchMachineState>(() => ({
  targets: {},
  starts: {},
}));

/** Pick where the first prompt runs; a failed start's card goes with the previous pick. */
export function setLaunchTarget(featureId: number, target: LaunchTarget | null): void {
  useLaunchMachineStore.setState((state) => {
    const targets = { ...state.targets };
    if (target) targets[featureId] = target;
    else delete targets[featureId];
    if (state.starts[featureId]?.status !== "failed") return { targets };
    const starts = { ...state.starts };
    delete starts[featureId];
    return { targets, starts };
  });
}

export function setLaunchStart(featureId: number, start: LaunchStart | null): void {
  useLaunchMachineStore.setState((state) => {
    const starts = { ...state.starts };
    if (start) starts[featureId] = start;
    else delete starts[featureId];
    return { starts };
  });
}

/** Forget a conversation's choice and start (it started elsewhere, or was deleted). */
export function clearLaunch(featureId: number): void {
  setLaunchTarget(featureId, null);
  setLaunchStart(featureId, null);
}
