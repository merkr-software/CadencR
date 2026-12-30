import { ChevronDownIcon } from "lucide-react";
import type { ReactElement } from "react";

import {
  AdaptiveMenu,
  AdaptiveMenuContent,
  AdaptiveMenuItem,
  AdaptiveMenuTrigger,
} from "@/components/PhoneSheetMenu";
import { Button } from "@/components/ui/button";
import { TOOL_BUTTON_CLASS } from "@/components/view-tabs/tool-button";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import type { EditorTab } from "@/stores/editor-store-types";
import { FileSymbolIcon } from "./file-icons";

interface OpenFileItemsProps {
  tabs: readonly EditorTab[];
  activeFilePath: string | null;
  nameOf: (tab: EditorTab) => string;
  onSelect: (filePath: string) => void;
}

/** Every open file by name: the row only shows those it has room for. */
export function OpenFilesMenu(items: OpenFileItemsProps): ReactElement {
  const { t } = useUiTranslation();
  const label = t("workspace.editor.editorSubTabs.openFiles", "Open files");
  return (
    <AdaptiveMenu>
      <AdaptiveMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          title={label}
          className={cn(TOOL_BUTTON_CLASS, "shrink-0 self-center phone:size-9")}
        >
          <ChevronDownIcon className="size-3.5" aria-hidden />
        </Button>
      </AdaptiveMenuTrigger>
      <AdaptiveMenuContent align="end" sheetTitle={label} className="max-h-80 max-w-80">
        <OpenFileItems {...items} />
      </AdaptiveMenuContent>
    </AdaptiveMenu>
  );
}

/** Mounted with the open menu: typing in a file re-renders the row, not this list. */
function OpenFileItems({
  tabs,
  activeFilePath,
  nameOf,
  onSelect,
}: OpenFileItemsProps): ReactElement {
  return (
    <>
      {tabs.map((tab) => (
        <AdaptiveMenuItem
          key={tab.filePath}
          aria-current={tab.filePath === activeFilePath || undefined}
          className={cn(tab.filePath === activeFilePath && "font-medium text-foreground")}
          onSelect={() => onSelect(tab.filePath)}
        >
          <FileSymbolIcon fileName={tab.fileName} className="flex shrink-0 items-center" />
          <span className="min-w-0 truncate">{nameOf(tab)}</span>
          {tab.isDirty && (
            <span aria-hidden className="ml-auto size-[7px] shrink-0 rounded-full bg-foreground" />
          )}
        </AdaptiveMenuItem>
      ))}
    </>
  );
}
