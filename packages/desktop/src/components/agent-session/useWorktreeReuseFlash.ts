import { useEffect, useRef, useState } from "react";

const REUSE_FLASH_MS = 420;

/** One-shot pulse when a reusable worktree selection lands after mount. */
export function useWorktreeReuseFlash(isReusable: boolean, selectedBranch: string | null): boolean {
  const [reuseFlash, setReuseFlash] = useState(false);
  const skipReuseFlash = useRef(true);
  const reuseFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (skipReuseFlash.current) {
      skipReuseFlash.current = false;
      return;
    }
    if (!isReusable || selectedBranch == null) {
      setReuseFlash(false);
      return;
    }
    setReuseFlash(true);
    if (reuseFlashTimer.current != null) clearTimeout(reuseFlashTimer.current);
    reuseFlashTimer.current = setTimeout(() => {
      setReuseFlash(false);
      reuseFlashTimer.current = null;
    }, REUSE_FLASH_MS);
    return () => {
      if (reuseFlashTimer.current != null) {
        clearTimeout(reuseFlashTimer.current);
        reuseFlashTimer.current = null;
      }
    };
  }, [isReusable, selectedBranch]);

  return reuseFlash;
}
