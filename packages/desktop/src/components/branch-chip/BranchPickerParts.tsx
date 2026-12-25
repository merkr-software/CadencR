import type { KeyboardEvent, ReactElement, ReactNode } from "react";

import { useInPhoneSheet } from "@/components/PhoneSheet";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * A branch's name in a list: cut to one line on desktop, whole and wrapped on
 * phone, since two branches often differ only by their last characters.
 */
export const BRANCH_NAME_CLASS =
  "min-w-0 truncate font-mono text-xs phone:text-sm phone:leading-snug phone:whitespace-normal phone:wrap-anywhere";

/** Marks a picker's root, so its rows know when its search field has the focus. */
export const BRANCH_PICKER_CLASS = "group/branch-picker flex flex-col";

/**
 * A pickable row. The active one is what Enter picks: always shown on desktop,
 * where the search field opens focused; on phone only while that field has the
 * focus, else the first row of a sheet reads as already chosen.
 */
export function branchRowClass({
  isSelected,
  isActive,
}: {
  isSelected: boolean;
  isActive: boolean;
}): string {
  return cn(
    "flex w-full items-center gap-2 py-1.5 text-left text-sm hover:bg-accent phone:min-h-11 phone:px-4 phone:py-2",
    isSelected && "bg-accent/50",
    isActive && "desktop:bg-accent phone:group-has-[input:focus]/branch-picker:bg-accent",
  );
}

/**
 * The search field on top of a branch picker. It takes the focus as the
 * popover opens, but never in a phone sheet, where that would raise the
 * keyboard over the list.
 */
export function BranchSearchField({
  placeholder,
  value,
  onChange,
  onKeyDown,
}: {
  placeholder: string;
  value: string;
  onChange: (query: string) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}): ReactElement {
  const inSheet = useInPhoneSheet();
  return (
    <div className="shrink-0 border-b px-2 pt-2 pb-1.5 phone:px-4 phone:py-0">
      <Input
        variant="ghost"
        autoFocus={!inSheet}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="h-7 phone:h-11"
      />
    </div>
  );
}

/**
 * A branch row's name and its tags (default, remote, in use). One line on
 * desktop; on phone the name over a line of tags.
 */
export function BranchRowLabel({
  name,
  children,
}: {
  name: string;
  children?: ReactNode;
}): ReactElement {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2 phone:flex-col phone:items-start phone:gap-0.5">
      <span className={cn(BRANCH_NAME_CLASS, "flex-1 phone:flex-none")}>{name}</span>
      <span className="contents text-[10px] text-muted-foreground phone:flex phone:flex-wrap phone:gap-x-2 phone:text-xs phone:empty:hidden">
        {children}
      </span>
    </span>
  );
}
