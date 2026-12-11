/**
 * Conversations deleted from this client. Feature ids are never reused
 * (`AUTOINCREMENT`), so a write still aimed at one (a draft flushed as its
 * view unmounts) would only fail on the database's foreign keys: writers
 * check here and drop it instead.
 */
const deleted = new Set<number>();

export function noteFeatureDeleted(featureId: number): void {
  deleted.add(featureId);
}

export function isFeatureDeleted(featureId: number): boolean {
  return deleted.has(featureId);
}
