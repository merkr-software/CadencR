import { useCallback, useMemo } from "react";
import { useSetting } from "@/hooks/useSetting";
import {
  HOME_HIDDEN_SETTING,
  HOME_ORDER_SETTING,
  HOME_SECTION_IDS,
  parseHomeHidden,
  parseHomeOrder,
  serializeHomeSections,
  type HomeSectionId,
} from "@/lib/home/home-sections";

export interface HomeSections {
  /** Every section, hidden ones included, in the user's order. */
  order: readonly HomeSectionId[];
  hidden: ReadonlySet<HomeSectionId>;
  /** Whether they are the user's, or not read yet. */
  isReady: boolean;
  /** The user's choice could not be read: showing or changing the default one would lose it. */
  error: unknown;
  isSaving: boolean;
  setOrder: (order: readonly HomeSectionId[]) => void;
  setShown: (id: HomeSectionId, shown: boolean) => void;
  reset: () => void;
}

/**
 * What the Home tab shows and in which order, for every conversation. A change
 * applies once the service has confirmed it.
 */
export function useHomeSections({ enabled = true }: { enabled?: boolean } = {}): HomeSections {
  const storedOrder = useSetting(HOME_ORDER_SETTING, { enabled });
  const storedHidden = useSetting(HOME_HIDDEN_SETTING, { enabled });
  const { setValue: writeOrder } = storedOrder;
  const { setValue: writeHidden } = storedHidden;
  const order = useMemo(() => parseHomeOrder(storedOrder.value), [storedOrder.value]);
  const hidden = useMemo(() => parseHomeHidden(storedHidden.value), [storedHidden.value]);

  const setOrder = useCallback(
    (next: readonly HomeSectionId[]): void => void writeOrder(serializeHomeSections(next)),
    [writeOrder],
  );
  const setShown = useCallback(
    (id: HomeSectionId, shown: boolean): void =>
      // From the confirmed list: two switches in a row each keep the other's change.
      void writeHidden((current) => {
        const next = new Set(parseHomeHidden(current));
        if (shown) next.delete(id);
        else next.add(id);
        return serializeHomeSections(HOME_SECTION_IDS.filter((entry) => next.has(entry)));
      }),
    [writeHidden],
  );
  const reset = useCallback((): void => {
    void writeOrder(serializeHomeSections(HOME_SECTION_IDS));
    void writeHidden(serializeHomeSections(parseHomeHidden(null)));
  }, [writeHidden, writeOrder]);

  // A value read before a failed refresh is still the user's.
  const error =
    (storedOrder.value === null && storedOrder.error) ||
    (storedHidden.value === null && storedHidden.error) ||
    null;
  // Asked again after a failure, a setting counts as fetched and has no error.
  const isLoading = storedOrder.isLoading || storedHidden.isLoading;
  const isReady = storedOrder.isFetched && storedHidden.isFetched && !isLoading && error === null;
  const isSaving = storedOrder.isSaving || storedHidden.isSaving;
  return useMemo(
    () => ({ order, hidden, isReady, error, isSaving, setOrder, setShown, reset }),
    [order, hidden, isReady, error, isSaving, setOrder, setShown, reset],
  );
}
