import { type ReactElement } from "react";

import { AdaptivePopoverContent } from "@/components/PhoneSheetMenu";
import { useUiTranslation } from "@/lib/i18n/ui";
import { BranchMenu, type BranchMenuProps } from "./BranchMenu";

/** `BranchMenu` in its popover on desktop, in its sheet on phone. */
export function BranchMenuContent(props: BranchMenuProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <AdaptivePopoverContent
      align="start"
      collisionPadding={12}
      className="flex max-h-(--radix-popover-content-available-height) w-[29rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden p-0"
      onOpenAutoFocus={focusTarget}
      sheetTitle={t("workspace.git.branchMenu.manage", "Branch, target and worktree")}
    >
      <BranchMenu {...props} />
    </AdaptivePopoverContent>
  );
}

/** Lands on the target, what the menu is opened for most, not on a copy button. */
function focusTarget(event: Event): void {
  const content = event.currentTarget;
  if (!(content instanceof HTMLElement)) return;
  const target = content.querySelector<HTMLElement>("[data-branch-target-field]");
  if (!target) return;
  event.preventDefault();
  target.focus();
}
