import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { EllipsisIcon, Loader2Icon, type LucideIcon } from "lucide-react";
import { memo, useMemo, type ReactElement, type ReactNode } from "react";
import { KBD_HINT_PROPS, KbdShortcut } from "@/components/KbdShortcut";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import type { PrIndicatorTone } from "@/components/PrStatusIndicators";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TOOL_BUTTON_CLASS } from "@/components/view-tabs/tool-button";
import { ViewTabList } from "@/components/view-tabs/ViewTabList";
import { VIEW_TAB_FOCUS_CLASS, viewTabClass } from "@/components/view-tabs/view-tab-classes";
import { useDelayedPending } from "@/hooks/useDelayedPending";
import type { ShortcutId } from "@/lib/shortcuts/registry";
import { cn } from "@/lib/utils";
import { GIT_VIEW_SPINNER_DELAY_MS, gitTargetLabel, gitViews } from "./gitViews";
import { ChangesCount, changesStatusLabel, PrOthersCount, PrTabSignal } from "./GitTabSignals";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { guideAnchor } from "@/lib/guides/guide-anchor";

export type GitViewMode = "uncommitted" | "vs-target" | "pr" | "graph" | "branches" | "stashes";

/**
 * Under this width of the row, the occasional views move to a menu; the one
 * that is open stays in the row.
 *
 * Sized against the row rather than the window: this pane is routinely a narrow
 * column next to the agent stream. `rem` on purpose, so the threshold follows
 * the user's text scale.
 */
const ROOMY_ONLY = "@max-[27rem]:hidden";
const NARROW_ONLY = "hidden @max-[27rem]:flex";

export interface GitTabToggleProps {
  value: GitViewMode;
  onChange: (value: GitViewMode) => void;
  /** Branch shown in the "vs <branch>" label; falls back to "vs target". */
  targetBranch?: string;
  prLabel?: string;
  prNumber?: number;
  /** Colours the proposal's dot, so its health reads from any other sub-view. */
  prTone?: PrIndicatorTone;
  prAttention?: boolean;
  /** Open proposals on the conversation's other branches, and the most urgent one's tone. */
  prOtherCount?: number;
  prOtherTone?: PrIndicatorTone;
  /** Working-tree file count shown on the Changes tab. */
  uncommittedCount?: number;
  conflictCount?: number;
  /**
   * The view whose persistence round trip is still in flight, if any. Pass it
   * raw: the strip decides when a round trip has been slow enough to show.
   */
  pendingValue?: GitViewMode | null;
}

/**
 * The Git tab's sub-navigation.
 *
 * Split into two ranks on purpose. "Changes", the target diff, and the proposal
 * are what a developer moves between all day: they are named, and carry live
 * state (a file count, the proposal's number and health), which makes the row
 * answer "anything waiting for me?" without opening anything. History, branches
 * and stashes are occasional: icons, then a menu when the row is narrow.
 */
export const GitTabToggle = memo(function GitTabToggle({
  value,
  onChange,
  targetBranch,
  prLabel: providedPrLabel,
  prNumber,
  prTone = "neutral",
  prAttention = false,
  prOtherCount = 0,
  prOtherTone = "neutral",
  uncommittedCount,
  conflictCount = 0,
  pendingValue = null,
}: GitTabToggleProps) {
  const { t } = useUiTranslation();
  const [CHANGES_VIEW, TARGET_VIEW, PR_VIEW, ...SECOND_RANK] = useMemo(() => gitViews(t), [t]);
  const prLabel = providedPrLabel ?? PR_VIEW.label;
  // A save against a local database lands in a couple of frames: a spinner
  // shown at once would come and go before the eye resolves it.
  const slowPending = useDelayedPending(pendingValue, GIT_VIEW_SPINNER_DELAY_MS);
  const tabProps = (mode: GitViewMode) => ({
    mode,
    active: value === mode,
    pending: slowPending === mode,
    onChange,
  });

  return (
    <div className="flex min-w-0 items-stretch">
      <ViewTabList
        {...guideAnchor("git.views")}
        label={t("workspace.git.gitTabToggle.gitViewMode", "Git view mode")}
        activeKey={value}
      >
        <Tab
          {...tabProps(CHANGES_VIEW.mode)}
          label={CHANGES_VIEW.label}
          statusLabel={changesStatusLabel(uncommittedCount, conflictCount, t)}
          hint={CHANGES_VIEW.hint}
          shortcutId={CHANGES_VIEW.shortcutId}
        >
          <ChangesCount uncommittedCount={uncommittedCount} conflictCount={conflictCount} />
        </Tab>
        <Tab
          {...tabProps(TARGET_VIEW.mode)}
          label={gitTargetLabel(targetBranch, t)}
          hint={targetHint(targetBranch, t)}
          shortcutId={TARGET_VIEW.shortcutId}
        />
        <Tab
          {...tabProps(PR_VIEW.mode)}
          label={prNumber == null ? prLabel : `#${prNumber}`}
          // The visible label sheds the noun once there is a number to show, but
          // "#128" on its own is not a name: screen readers get the whole thing.
          name={prNumber == null ? prLabel : `${prLabel} #${prNumber}`}
          hint={t(
            "workspace.git.gitTabToggle.proposalDetails",
            "{{proposal}} status, checks, and comments",
            { proposal: prLabel },
          )}
          shortcutId={PR_VIEW.shortcutId}
        >
          <PrTabSignal tone={prTone} attention={prAttention} hasPr={prNumber != null} />
          <PrOthersCount count={prOtherCount} tone={prOtherTone} />
        </Tab>
        <span
          aria-hidden
          className={cn("mx-1 h-3.5 w-px shrink-0 self-center bg-border", ROOMY_ONLY)}
        />
        {SECOND_RANK.map((view) => (
          <Tab
            key={view.mode}
            {...tabProps(view.mode)}
            icon={view.icon}
            label={view.label}
            hint={view.hint}
            shortcutId={view.shortcutId}
            className={value === view.mode ? undefined : ROOMY_ONLY}
          />
        ))}
      </ViewTabList>
      <MoreViewsMenu
        views={SECOND_RANK}
        value={value}
        pending={SECOND_RANK.some((view) => view.mode === slowPending)}
        onChange={onChange}
      />
    </div>
  );
});

interface OccasionalView {
  mode: GitViewMode;
  icon: LucideIcon;
  label: string;
  shortcutId: ShortcutId;
}

/** The occasional views of a narrow row, by name. */
function MoreViewsMenu({
  views,
  value,
  pending,
  onChange,
}: {
  views: readonly OccasionalView[];
  value: GitViewMode;
  /** One of them is being opened: its own tab is out of the row until then. */
  pending: boolean;
  onChange: (value: GitViewMode) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const label = t("workspace.git.gitTabToggle.moreViews", "More Git views");
  return (
    <div className={cn("shrink-0 items-center", NARROW_ONLY)}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            aria-busy={pending}
            title={label}
            className={TOOL_BUTTON_CLASS}
          >
            {pending ? (
              <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
            ) : (
              <EllipsisIcon className="size-3.5" aria-hidden />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {views
            .filter((view) => view.mode !== value)
            .map((view) => (
              <MoreViewsItem key={view.mode} view={view} onChange={onChange} />
            ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function MoreViewsItem({
  view: { mode, icon: Icon, label, shortcutId },
  onChange,
}: {
  view: OccasionalView;
  onChange: (value: GitViewMode) => void;
}): ReactElement {
  const keys = useShortcutKeys(shortcutId);
  return (
    <DropdownMenuItem onSelect={() => onChange(mode)}>
      <Icon className="size-3.5" aria-hidden />
      {label}
      {keys.length > 0 && (
        <span {...KBD_HINT_PROPS} className="ml-auto pl-3 text-muted-foreground">
          <KbdShortcut keys={keys} variant="inline-sm" />
        </span>
      )}
    </DropdownMenuItem>
  );
}

interface TabProps {
  mode: GitViewMode;
  active: boolean;
  /** This tab's own save has been in flight long enough to be worth saying so. */
  pending: boolean;
  /** An occasional view: the icon stands for the label, which its tooltip gives. */
  icon?: LucideIcon;
  label: string;
  /** Accessible name, when the visible label is not one on its own. */
  name?: string;
  /**
   * The live state the tab shows, spelled out: `aria-label` replaces the whole
   * subtree, so without this the counts are announced to nobody.
   */
  statusLabel?: string;
  /** Tooltip copy: says what the view shows, since the label is often visible. */
  hint: string;
  shortcutId: ShortcutId;
  onChange: (mode: GitViewMode) => void;
  className?: string;
  children?: ReactNode;
}

function Tab({
  mode,
  active,
  pending,
  icon: Icon,
  label,
  name = label,
  statusLabel,
  hint,
  shortcutId,
  onChange,
  className,
  children,
}: TabProps): ReactElement {
  const combo = useShortcutKeys(shortcutId);
  return (
    <ShortcutTooltip
      label={Icon ? `${label} — ${hint}` : hint}
      keys={combo}
      className={cn("shrink-0", className)}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        tabIndex={active ? 0 : -1}
        aria-label={statusLabel ? `${name}, ${statusLabel}` : name}
        onClick={() => onChange(mode)}
        className={cn(viewTabClass(active), VIEW_TAB_FOCUS_CLASS)}
      >
        {pending ? (
          <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
        ) : (
          Icon && <Icon className="size-3.5" aria-hidden />
        )}
        {!Icon && <span className="max-w-36 truncate">{label}</span>}
        {children}
      </button>
    </ShortcutTooltip>
  );
}

function targetHint(targetBranch: string | undefined, t: UiTranslator): string {
  return targetBranch?.trim()
    ? t("workspace.git.gitTabToggle.diffAgainstBranch", "Diff against {{branch}}", {
        branch: targetBranch,
      })
    : t("workspace.git.gitTabToggle.diffAgainstTarget", "Diff against the target branch");
}
