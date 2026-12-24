/** Answers kept a short while, so going back to a list or a ticket asks nothing. */
export class ShortCache<T> {
  private readonly entries = new Map<string, { value: T; at: number }>();

  constructor(
    private readonly maxAgeMs: number,
    private readonly maxEntries: number,
  ) {}

  get(key: string): T | null {
    const entry = this.entries.get(key);
    if (!entry || Date.now() - entry.at > this.maxAgeMs) return null;
    return entry.value;
  }

  set(key: string, value: T): void {
    this.entries.delete(key);
    this.entries.set(key, { value, at: Date.now() });
    const oldest = this.entries.keys().next();
    if (this.entries.size > this.maxEntries && !oldest.done) this.entries.delete(oldest.value);
  }
}
