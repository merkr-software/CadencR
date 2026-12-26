import { useEffect } from "react";
import type { CadencrClient, JsonValue } from "@cadencr/tab-sdk";
import { useCadencr } from "@cadencr/tab-sdk/react";

import { asPageError, type PageError } from "./errors";
import { Shared, useShared } from "./shared";

interface State<T> {
  value: T;
  loading: boolean;
  /** It could not be read: nothing is written over it until it is. */
  error: PageError | null;
}

/** A value kept on this computer, one for the whole page. */
class Saved<T extends JsonValue> {
  readonly state: Shared<State<T>>;
  /** Asked for before the stored value was known. */
  private waiting: ((value: T) => T)[] = [];
  private asked = false;

  constructor(
    private readonly client: CadencrClient,
    private readonly key: string,
    private readonly initial: T,
  ) {
    this.state = new Shared<State<T>>({ value: initial, loading: true, error: null });
  }

  readonly read = (): void => {
    if (this.asked) return;
    this.asked = true;
    this.state.set({ value: this.initial, loading: true, error: null });
    this.client.storage.get<T>(this.key).then(
      (stored) => {
        const changes = this.waiting;
        this.waiting = [];
        this.state.set({ value: stored ?? this.initial, loading: false, error: null });
        changes.forEach(this.change);
      },
      (failure: unknown) => {
        this.asked = false;
        const error = asPageError(failure);
        if (this.waiting.length > 0) this.say("It could not be read on this computer", error);
        this.waiting = [];
        this.state.set({ value: this.initial, loading: false, error });
      },
    );
  };

  /** Changes made in a row all count: each starts from the one before. */
  readonly change = (change: (value: T) => T): void => {
    const { value, loading, error } = this.state.get();
    if (loading || error) {
      this.waiting.push(change);
      this.read();
      return;
    }
    const next = change(value);
    this.state.set({ value: next, loading: false, error: null });
    this.client.storage.set(this.key, next).catch((failure: unknown) => {
      // It stays on screen, where it can still be sent.
      this.say("It could not be saved on this computer", asPageError(failure));
    });
  };

  private say(title: string, { message }: PageError): void {
    void this.client.ui.toast({ title, description: message, variant: "error" });
  }
}

export interface SavedValue<T> extends State<T> {
  change: (change: (value: T) => T) => void;
  retry: () => void;
}

/** One hook for one kind of value: `key` tells them apart. */
export function savedByKey<T extends JsonValue>(initial: T): (key: string) => SavedValue<T> {
  const byClient = new WeakMap<CadencrClient, Map<string, Saved<T>>>();
  const of = (client: CadencrClient, key: string): Saved<T> => {
    const all = byClient.get(client) ?? new Map<string, Saved<T>>();
    byClient.set(client, all);
    const saved = all.get(key) ?? new Saved(client, key, initial);
    all.set(key, saved);
    return saved;
  };
  return function useSaved(key) {
    const saved = of(useCadencr(), key);
    const state = useShared(saved.state);
    useEffect(() => saved.read(), [saved]);
    return { ...state, change: saved.change, retry: saved.read };
  };
}
