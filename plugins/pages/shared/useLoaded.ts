import { useCallback, useEffect, useState } from "react";

import { asTicketError } from "./errors";
import type { TicketError } from "./ticket";

export interface Loaded<T> {
  value: T | null;
  loading: boolean;
  error: TicketError | null;
  /** Reads it again from nothing, as after a failure. */
  reload: () => void;
  /** Reads it again behind the value on screen, kept if that fails. */
  refresh: () => void;
}

interface State<T> {
  load: (() => Promise<T>) | null;
  value: T | null;
  error: TicketError | null;
}

/**
 * One value read when `load` changes; `null` reads nothing. Keep `load` stable.
 * `delayMs` waits first, so moving quickly past something never asks for it.
 */
export function useLoaded<T>(load: (() => Promise<T>) | null, delayMs = 0): Loaded<T> {
  const [state, setState] = useState<State<T>>({ load: null, value: null, error: null });
  const [attempt, setAttempt] = useState({ quiet: false });
  useEffect(() => {
    if (!load) return;
    let current = true;
    const { quiet } = attempt;
    if (!quiet) setState({ load: null, value: null, error: null });
    const timer = setTimeout(() => {
      load().then(
        (value) => current && setState({ load, value, error: null }),
        (error: unknown) => {
          if (!current) return;
          const failed = { load, value: null, error: asTicketError(error) };
          setState((shown) =>
            quiet && shown.load === load && shown.value !== null ? shown : failed,
          );
        },
      );
    }, delayMs);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [attempt, delayMs, load]);
  const settled = state.load === load;
  return {
    value: settled ? state.value : null,
    loading: load !== null && !settled,
    error: settled ? state.error : null,
    reload: useCallback(() => setAttempt({ quiet: false }), []),
    refresh: useCallback(() => setAttempt({ quiet: true }), []),
  };
}
