import type { ReactNode } from "react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { ChevronRightIcon, Loader2Icon } from "lucide-react";
import { FeatureHierarchyGutter } from "@/components/FeatureHierarchyGutter";
import type { Feature } from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { cn } from "@/lib/utils";

interface ArchivedFeatureSectionProps {
  features: readonly Feature[];
  /** Total count when the section is collapsed and rows are loaded lazily. */
  count?: number;
  /** Keep the section rendered even when `count` is 0 (e.g. while expanded loading/retrying). */
  keepVisible?: boolean;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
  /** Idle conversations use the dormant fold instead of the archived fold. */
  dormant?: boolean;
}

/** A folded group of a project's conversations behind a quiet "Label · N" row. */
export function ArchivedFeatureSection({
  features,
  count,
  keepVisible = false,
  expanded,
  onToggle,
  children,
  dormant = false,
}: ArchivedFeatureSectionProps) {
  const { t } = useUiTranslation();
  const label = dormant
    ? t("sidebar.fold.dormant", "Dormant")
    : t("sidebar.fold.archived", "Archived");
  const totalCount = count ?? features.length;
  if (totalCount === 0 && !keepVisible) return null;
  return (
    <>
      <button
        type="button"
        data-feature-fold={dormant ? "dormant" : "archived"}
        aria-expanded={expanded}
        aria-label={t("sidebar.fold.count", "{{label}} ({{count}})", {
          label,
          count: totalCount,
        })}
        className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground outline-none phone:min-h-11 transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:bg-accent/40 focus-visible:text-foreground"
        onClick={onToggle}
      >
        <FeatureHierarchyGutter>
          <ChevronRightIcon
            className={cn("size-3 transition-transform", expanded && "rotate-90")}
          />
        </FeatureHierarchyGutter>
        <span className="font-medium">{label}</span>
        <span className="ml-auto tabular-nums text-muted-foreground/70">{totalCount}</span>
      </button>
      {expanded && children}
    </>
  );
}

export function ArchivedFeatureList({
  features,
  count,
  expanded,
  isLoading = false,
  error = null,
  onRetry,
  onToggle,
  renderFeature,
}: Omit<ArchivedFeatureSectionProps, "children"> & {
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  renderFeature: (feature: Feature) => ReactNode;
}) {
  const { t } = useUiTranslation();
  return (
    <ArchivedFeatureSection
      features={features}
      count={count}
      keepVisible={expanded && (isLoading || Boolean(error))}
      expanded={expanded}
      onToggle={onToggle}
    >
      {/* The outer box carries the project's guide segment, which the
          scroller would clip (sidebar-rows.css). */}
      <div>
        {isLoading ? (
          <div
            role="status"
            aria-busy="true"
            className="flex items-center gap-1.5 px-2 py-1.5 text-[11px] text-muted-foreground"
          >
            <Loader2Icon className="size-3 shrink-0 animate-spin" aria-hidden />
            <span>{t("sidebar.fold.loadingArchived", "Loading archived…")}</span>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 px-2 py-1.5 text-[11px] text-destructive"
          >
            <span className="truncate">
              {apiErrorMessage(
                error,
                t("sidebar.fold.archivedLoadFailed", "Failed to load archived"),
              )}
            </span>
            {onRetry && (
              <button
                type="button"
                className="shrink-0 underline underline-offset-2 hover:text-foreground"
                onClick={onRetry}
              >
                {t("common.retry", "Retry")}
              </button>
            )}
          </div>
        ) : (
          <div className="max-h-[calc(5*2.25rem)] overflow-y-auto">
            {features.map((feature) => renderFeature(feature))}
          </div>
        )}
      </div>
    </ArchivedFeatureSection>
  );
}
