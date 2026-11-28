/** Least-recently-used map: a hit moves the entry to the back of eviction order. */
export class LruCache<V> {
  private readonly map = new Map<string, V>();

  constructor(private readonly capacity: number) {}

  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value !== undefined) {
      this.map.delete(key);
      this.map.set(key, value);
    }
    return value;
  }

  set(key: string, value: V): void {
    this.map.delete(key);
    if (this.map.size >= this.capacity) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, value);
  }

  /** Removes `key`; returns whether it was there. */
  delete(key: string): boolean {
    return this.map.delete(key);
  }

  /** Every entry, least recently used first. */
  entries(): MapIterator<[string, V]> {
    return this.map.entries();
  }
}
