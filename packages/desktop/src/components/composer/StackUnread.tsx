import type { ReactElement } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/ui";
import { StackSection } from "./ComposerStack";

/** What a section would show could not be read: say so rather than hide it. */
export function StackUnread({
  label,
  retrying,
  onRetry,
}: {
  label: string;
  retrying: boolean;
  onRetry: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <StackSection tone="attention" label={label}>
      <div role="alert" className="flex items-center gap-3 px-2 py-1 text-xs">
        <p className="min-w-0 flex-1 text-muted-foreground">{label}</p>
        <Button
          variant="ghost"
          size="xs"
          className="phone:h-11 phone:px-3"
          disabled={retrying}
          onClick={onRetry}
        >
          {retrying && <Loader2 className="animate-spin" />}
          {t("common.retry", "Retry")}
        </Button>
      </div>
    </StackSection>
  );
}
