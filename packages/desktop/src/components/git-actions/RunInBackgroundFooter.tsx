import type { ReactElement } from "react";
import { Minimize2 } from "lucide-react";

import { KbdShortcut } from "@/components/KbdShortcut";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { useUiTranslation } from "@/lib/i18n/ui";

const SUBMIT_KEYS: string[] = ["cmd", "enter"];

/**
 * Footer of a Git action dialog while its run is in flight: the one way out
 * sends the run to the background (⌘/Ctrl+Enter does the same), where the
 * header's button brings it back.
 */
export function RunInBackgroundFooter({ onClose }: { onClose: () => void }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <DialogFooter>
      <Button variant="outline" onClick={onClose}>
        <Minimize2 className="mr-2 size-4" />
        {t("workspace.git.runInBackgroundFooter.runInBackground", "Run in background")}
        <KbdShortcut keys={SUBMIT_KEYS} variant="hint" />
      </Button>
    </DialogFooter>
  );
}
