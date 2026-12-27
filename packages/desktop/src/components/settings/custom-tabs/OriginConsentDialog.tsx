import { Globe } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";

import type { OriginQuestion } from "./useSaveConfiguration";

/**
 * The consent for a site the user entered in a setting (docs/CUSTOM_TABS.md
 * §11.4): the manifest could not name it, so it is asked for when it is saved.
 */
export function OriginConsentDialog({
  name,
  question,
}: {
  name: string;
  question: OriginQuestion | null;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <Dialog open={question !== null} onOpenChange={(open) => !open && question?.answer(false)}>
      <DialogContent className="gap-0 p-0 sm:max-w-md">
        <DialogHeader className="border-b border-border px-6 py-4">
          <DialogTitle className="text-base font-semibold">
            {t("customPages.origin.title", "Let “{{name}}” contact this site?", { name })}
          </DialogTitle>
          <DialogDescription className="text-xs">
            <UiTrans
              i18nKey="customPages.origin.description"
              defaults="{{name}} can then send requests to this site through Cadencr, with the credentials you enter for it. Credentials saved for a previous site are removed."
              values={{ name }}
            />
          </DialogDescription>
        </DialogHeader>
        <p className="flex items-center gap-2.5 px-6 py-5 font-mono text-sm break-all">
          <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {question?.origin}
        </p>
        <DialogFooter className="border-t border-border px-6 py-4">
          <Button type="button" variant="outline" onClick={() => question?.answer(false)}>
            {t("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => question?.answer(true)}>
            {t("customPages.origin.allow", "Allow and save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
