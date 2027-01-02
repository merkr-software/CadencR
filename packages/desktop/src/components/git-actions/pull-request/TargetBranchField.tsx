import { useCallback, useState, type ReactElement } from "react";
import { Check, ChevronDown } from "lucide-react";

import { phoneBranchListHeight } from "@/components/branch-menu/BranchList";
import {
  BRANCH_PICKER_CLASS,
  branchRowClass,
  BranchRowLabel,
  BranchSearchField,
} from "@/components/branch-menu/BranchPickerParts";
import { useInPhoneSheet } from "@/components/PhoneSheet";
import {
  AdaptivePopover,
  AdaptivePopoverContent,
  AdaptivePopoverTrigger,
} from "@/components/PhoneSheetMenu";
import { Button } from "@/components/ui/button";
import {
  useFilteredVirtualList,
  type FilteredVirtualListRowContext,
} from "@/hooks/useFilteredVirtualList";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

interface TargetBranchFieldProps {
  target: string;
  branches: string[];
  disabled: boolean;
  onPick: (branch: string) => void;
}

/** The branch the pull request goes into, picked among the remote's. */
export function TargetBranchField({
  target,
  branches,
  disabled,
  onPick,
}: TargetBranchFieldProps): ReactElement {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false);
  const label = t("workspace.git.createPullRequest.targetBranch", "Target branch");
  const pick = useCallback(
    (branch: string): void => {
      onPick(branch);
      setOpen(false);
    },
    [onPick],
  );
  return (
    <AdaptivePopover open={open} onOpenChange={setOpen}>
      <AdaptivePopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          aria-label={t(
            "workspace.git.createPullRequest.changeTarget",
            "Target branch: {{branch}}",
            { branch: target },
          )}
          title={target}
          className="max-w-full min-w-0 shrink font-mono text-xs phone:h-11 phone:text-sm"
        >
          <span className="truncate">{target}</span>
          <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
        </Button>
      </AdaptivePopoverTrigger>
      <AdaptivePopoverContent
        align="start"
        className="w-80 max-w-[calc(100vw-2rem)] p-0"
        sheetTitle={label}
        sheetTitleVisible
      >
        <TargetBranchList target={target} branches={branches} onPick={pick} />
      </AdaptivePopoverContent>
    </AdaptivePopover>
  );
}

const branchName = (branch: string): string => branch;

function TargetBranchList({
  target,
  branches,
  onPick,
}: Omit<TargetBranchFieldProps, "disabled">): ReactElement {
  const { t } = useUiTranslation();
  const inSheet = useInPhoneSheet();
  const [query, setQuery] = useState("");
  const renderRow = useCallback(
    ({ item, isActive, open }: FilteredVirtualListRowContext<string>) => (
      <button
        type="button"
        onClick={open}
        aria-current={item === target}
        className={cn("px-2", branchRowClass({ isSelected: item === target, isActive }))}
      >
        <BranchRowLabel name={item} />
        {item === target && <Check className="size-3.5 shrink-0 text-primary" aria-hidden />}
      </button>
    ),
    [target],
  );
  const { list, onKeyDown } = useFilteredVirtualList({
    items: branches,
    query,
    getLabel: branchName,
    onPick,
    renderRow,
    height: inSheet ? phoneBranchListHeight(branches.length) : 256,
    rowHeight: 28,
    emptyState: (
      <p className="p-3 text-center text-sm text-muted-foreground">
        {t("workspace.git.branchPicker.noMatchingBranches", "No matching branches.")}
      </p>
    ),
  });
  return (
    <div className={BRANCH_PICKER_CLASS}>
      <BranchSearchField
        placeholder={t("workspace.git.branchPicker.searchBranches", "Search branches…")}
        value={query}
        onChange={setQuery}
        onKeyDown={onKeyDown}
      />
      {list}
    </div>
  );
}
