import type { ReactElement } from "react";
import { CheckIcon, RssIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ListedGroup } from "@/lib/agents-view/composer-list";
import { useUiTranslation } from "@/lib/i18n/ui";

const ACTION_CLASS = "h-6 shrink-0 gap-1 rounded-md px-1.5 text-xs";

interface ComposerGroupHeaderProps {
  listed: ListedGroup;
  isFollowed: boolean;
  /** Every agent of the group is in the grid. */
  isAllIn: boolean;
  /** Null where following makes no sense: the grid follows every agent. */
  onFollow: (() => void) | null;
  onToggleAll: () => void;
}

/** A group of the list: follow it, or put everyone in the grid at once. */
export function ComposerGroupHeader({
  listed: { group, agents, canFollow },
  isFollowed,
  isAllIn,
  onFollow,
  onToggleAll,
}: ComposerGroupHeaderProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div role="row" className="flex items-center gap-1 bg-background px-3.5 pt-3 pb-1">
      <div role="gridcell" className="flex min-w-0 flex-1 items-baseline gap-1.5 text-[13px]">
        <span title={group.name} className="truncate font-semibold">
          {group.name}
        </span>
        <span className="text-[11px] text-muted-foreground tabular-nums">{agents.length}</span>
      </div>
      {onFollow && canFollow && (
        <div role="gridcell">
          <FollowButton isFollowed={isFollowed} name={group.name} onFollow={onFollow} />
        </div>
      )}
      {agents.length > 0 && (
        <div role="gridcell">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onToggleAll}
            className={`${ACTION_CLASS} text-muted-foreground`}
          >
            {isAllIn
              ? t("agents.view.compose.removeAll", "Remove all")
              : t("agents.view.compose.addAll", "Add all")}
          </Button>
        </div>
      )}
    </div>
  );
}

export function FollowButton({
  isFollowed,
  name,
  onFollow,
}: {
  isFollowed: boolean;
  name: string;
  onFollow: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const Icon = isFollowed ? CheckIcon : RssIcon;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={isFollowed}
      onClick={onFollow}
      title={
        isFollowed
          ? t("agents.view.compose.unfollow", "Stop following “{{name}}”", { name })
          : t("agents.view.compose.followHint", "Its next agents will come by themselves")
      }
      className={`${ACTION_CLASS} text-primary hover:text-primary aria-pressed:bg-primary/12`}
    >
      <Icon className="size-3" />
      {isFollowed
        ? t("agents.view.compose.followed", "Followed")
        : t("agents.view.compose.follow", "Follow")}
    </Button>
  );
}
