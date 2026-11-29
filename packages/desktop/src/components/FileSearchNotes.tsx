import type { ReactElement } from "react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { fileSearchNotes, type FileSearchGaps } from "@/lib/file-search-notes";
import { SearchOmissionNote } from "./SearchOmissionNote";

/**
 * The quiet lines above a file list saying what its search couldn't cover;
 * nothing at all when it covered everything. `className` styles the block.
 */
export function FileSearchNotes({
  gaps,
  className,
}: {
  gaps: FileSearchGaps | undefined;
  className?: string;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const notes = fileSearchNotes(t, gaps);
  if (notes.length === 0) return null;
  return (
    <div className={className}>
      {notes.map((note) => (
        <SearchOmissionNote key={note.key} icon={note.icon}>
          {note.text}
        </SearchOmissionNote>
      ))}
    </div>
  );
}
