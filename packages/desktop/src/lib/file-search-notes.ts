import { FileWarning, FolderX, type LucideIcon } from "lucide-react";
import type { FileSearchResponse } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";

/** One line saying what a search's results may be missing or hold by mistake. */
export interface SearchNote {
  key: string;
  icon: LucideIcon;
  text: string;
}

/** What a file search could not cover, as the service reports it. */
export type FileSearchGaps = Pick<FileSearchResponse, "skipped_entries" | "invalid_ignore_rules">;

/**
 * The lines a file search's results lead with: entries it couldn't read (the
 * list may be incomplete), then ignore-file patterns it couldn't apply (files
 * they would hide may show). Empty when it covered everything.
 */
export function fileSearchNotes(t: UiTranslator, gaps: FileSearchGaps | undefined): SearchNote[] {
  const notes: SearchNote[] = [];
  if (gaps && gaps.skipped_entries > 0) {
    notes.push({
      key: "skipped-entries",
      icon: FolderX,
      text: t("search.files.skipped", {
        count: gaps.skipped_entries,
        defaultValue_one: "{{count, number}} item couldn't be read, so results may be incomplete.",
        defaultValue_other:
          "{{count, number}} items couldn't be read, so results may be incomplete.",
      }),
    });
  }
  if (gaps && gaps.invalid_ignore_rules > 0) {
    notes.push({
      key: "invalid-ignore-rules",
      icon: FileWarning,
      text: t("search.files.invalidIgnoreRules", {
        count: gaps.invalid_ignore_rules,
        defaultValue_one:
          "{{count, number}} invalid pattern in an ignore file was skipped, so some ignored files may appear.",
        defaultValue_other:
          "{{count, number}} invalid patterns in ignore files were skipped, so some ignored files may appear.",
      }),
    });
  }
  return notes;
}
