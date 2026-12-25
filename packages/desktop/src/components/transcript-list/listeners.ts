/** A set of callbacks, subscribed to as `useSyncExternalStore` does. */
export class Listeners {
  private readonly callbacks = new Set<() => void>();

  readonly subscribe = (callback: () => void): (() => void) => {
    this.callbacks.add(callback);
    return () => {
      this.callbacks.delete(callback);
    };
  };

  notify(): void {
    for (const callback of this.callbacks) callback();
  }
}
