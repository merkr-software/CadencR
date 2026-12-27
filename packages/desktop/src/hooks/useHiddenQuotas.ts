import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetWorkspaceSettingQueryKey } from "@/api/generated";
import { useSetting } from "@/hooks/useSetting";
import {
  HIDDEN_QUOTAS_SETTING,
  parseHiddenQuotas,
  withHiddenQuota,
} from "@/lib/quota/quota-hidden";

/** The accounts whose limits the user hid, and how to hide or show one. */
export function useHiddenQuotas(): {
  /** Null until read: nothing says yet which accounts to leave alone. */
  hidden: readonly string[] | null;
  /** Why the latest read failed. Changes have to wait: they start from the stored list. */
  error: unknown;
  /** Resolves false after a failed write, already toasted. */
  setHidden: (account: string, hide: boolean) => Promise<boolean>;
} {
  const client = useQueryClient();
  const { value, error, setValue } = useSetting(HIDDEN_QUOTAS_SETTING);
  // `value` is null both when unset and when never read.
  const isRead = client.getQueryData(getGetWorkspaceSettingQueryKey(HIDDEN_QUOTAS_SETTING)) != null;
  const hidden = useMemo(() => (isRead ? parseHiddenQuotas(value) : null), [isRead, value]);
  const setHidden = useCallback(
    (account: string, hide: boolean) =>
      setValue(
        (current) =>
          current === undefined
            ? null
            : JSON.stringify(withHiddenQuota(parseHiddenQuotas(current), account, hide)),
        { compareAndSwap: true },
      ),
    [setValue],
  );
  return { hidden, error, setHidden };
}
