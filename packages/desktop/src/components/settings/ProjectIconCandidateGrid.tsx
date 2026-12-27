import { useUiTranslation } from "@/lib/i18n/ui";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ImageOff } from "lucide-react";
import type { ProjectIconCandidate } from "@/api/generated";
import { ProjectBadge } from "@/components/ProjectBadge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { useProjectColor } from "@/hooks/useProjectColor";
import { getFileName } from "@/lib/file-language";
import { projectIconBlob, projectIconQueryKey } from "@/lib/project-icon";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/lib/diff-thresholds";

/**
 * How many candidates render before the user asks for more: with the dot, two
 * full rows of the project settings. A repo can return up to 40, and every tile
 * fetches its own thumbnail — showing them all at once would fire 40 requests
 * for results the user will almost never scroll to, since ranking puts the
 * real logo in the first row.
 */
const INITIAL_VISIBLE = 13;

/** Tiles shown while the repository is scanned. */
const SCAN_PLACEHOLDERS = 6;

/** One choice of the grid: what the project would look like, and its name. */
function IconTileButton({
  name,
  title,
  selected,
  onSelect,
  children,
}: {
  name: string;
  title?: string;
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onSelect}
      title={title}
      aria-pressed={selected}
      className={cn(
        "relative flex min-w-0 flex-col items-center gap-1.5 rounded-lg p-2 outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring",
        selected
          ? "bg-accent text-foreground ring-1 ring-primary"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <span className="flex size-10 items-center justify-center">{children}</span>
      <span className="w-full truncate text-center text-[11px]">{name}</span>
      {selected ? (
        <Check className="absolute top-1 right-1 size-3 text-primary" aria-hidden />
      ) : null}
    </button>
  );
}

/** A logo found in the repository, fetched when its tile shows. */
function CandidateTile({
  projectId,
  candidate,
  selected,
  onSelect,
}: {
  projectId: number;
  candidate: ProjectIconCandidate;
  selected: boolean;
  onSelect: (path: string) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const { data: blob, isLoading } = useQuery({
    queryKey: projectIconQueryKey(projectId, candidate.path),
    queryFn: ({ signal }) => projectIconBlob(projectId, { path: candidate.path, signal }),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const url = useObjectUrl(blob);
  const [failed, setFailed] = useState(false);

  return (
    <IconTileButton
      name={candidate.name}
      title={t("projects.iconCandidate.size", "{{path}} · {{size}}", {
        path: candidate.path,
        size: formatBytes(candidate.size_bytes, t),
      })}
      selected={selected}
      onSelect={() => onSelect(candidate.path)}
    >
      {isLoading ? (
        <Skeleton className="size-9 rounded" />
      ) : url && !failed ? (
        <img
          src={url}
          alt=""
          aria-hidden
          onError={() => setFailed(true)}
          className="max-h-10 max-w-10 object-contain"
        />
      ) : (
        <ImageOff className="size-4 text-muted-foreground" />
      )}
    </IconTileButton>
  );
}

/**
 * Everything the project can look like, one choice among them: its color dot
 * (no icon, an empty path), the file picked by hand if any, then the logos the
 * repository scan found, best guess first.
 */
export function ProjectIconCandidateGrid({
  projectId,
  candidates,
  scanning,
  selectedPath,
  onSelect,
}: {
  projectId: number;
  candidates: ProjectIconCandidate[];
  scanning: boolean;
  selectedPath: string;
  onSelect: (path: string) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const color = useProjectColor(projectId);
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? candidates : candidates.slice(0, INITIAL_VISIBLE);
  const hidden = candidates.length - visible.length;
  // Picked by hand, or below the fold of the list: the choice always shows.
  const selectedApart =
    selectedPath !== "" && !visible.some((candidate) => candidate.path === selectedPath);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(5rem,1fr))] gap-2">
        <IconTileButton
          name={t("project.iconField.colorDot", "Color dot")}
          selected={selectedPath === ""}
          onSelect={() => onSelect("")}
        >
          <span className="size-3.5 rounded-full" style={{ backgroundColor: `#${color}` }} />
        </IconTileButton>
        {selectedApart ? (
          <IconTileButton
            name={getFileName(selectedPath)}
            title={selectedPath}
            selected
            onSelect={() => onSelect(selectedPath)}
          >
            <ProjectBadge
              projectId={projectId}
              className="size-10"
              fallback={<ImageOff className="size-4 text-muted-foreground" />}
            />
          </IconTileButton>
        ) : null}
        {scanning
          ? Array.from({ length: SCAN_PLACEHOLDERS }, (_, index) => (
              <div key={index} aria-hidden className="flex flex-col items-center gap-2 p-2">
                <Skeleton className="size-9 rounded" />
                <Skeleton className="h-2.5 w-12 rounded" />
              </div>
            ))
          : visible.map((candidate) => (
              <CandidateTile
                key={candidate.path}
                projectId={projectId}
                candidate={candidate}
                selected={candidate.path === selectedPath}
                onSelect={onSelect}
              />
            ))}
      </div>
      {hidden > 0 && !scanning ? (
        <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>
          {t("project.iconCandidateGrid.showMore", "Show {{count}} more", { count: hidden })}
        </Button>
      ) : null}
    </div>
  );
}
