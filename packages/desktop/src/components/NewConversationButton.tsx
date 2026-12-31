import type { ReactElement } from "react";
import { Loader2Icon, PlusIcon } from "lucide-react";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Button } from "@/components/ui/button";
import { useAddProject } from "@/hooks/useAddProject";
import { useNewConversation } from "@/hooks/useNewConversation";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useStartConversation } from "@/hooks/useStartConversation";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

/**
 * The sidebar's "+": a new conversation at once, its project still to choose
 * in its composer. `className` sizes it to the control it stands beside.
 */
export function NewConversationIconButton({
  className,
  toRight,
}: {
  className?: string;
  /** In the collapsed sidebar's rail, where a tooltip has no room below. */
  toRight?: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { open, isPending } = useNewConversation();
  const keys = useShortcutKeys("new-session");
  const label = t("palette.steps.newConversation", "New conversation");
  return (
    <ShortcutTooltip label={label} keys={keys} alignRight={!toRight} toRight={toRight}>
      <Button
        size="icon"
        data-new-conversation
        className={cn("shrink-0 rounded-md", className)}
        aria-label={label}
        aria-busy={isPending}
        disabled={isPending}
        onClick={open}
      >
        {isPending ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
      </Button>
    </ShortcutTooltip>
  );
}

/** An empty project's own button, on its home page. */
export function NewConversationButton({ projectId }: { projectId: number }): ReactElement {
  const { t } = useUiTranslation();
  const { start, isPending } = useStartConversation();
  return (
    <Button
      className="mt-4 phone:min-h-11"
      disabled={isPending}
      aria-busy={isPending}
      onClick={() => start(projectId)}
    >
      {isPending ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
      {t("palette.steps.newConversation", "New conversation")}
    </Button>
  );
}

/** Without a project there is nowhere to work: add one, and the conversation opens in it. */
export function AddFirstProjectButton(): ReactElement {
  const { t } = useUiTranslation();
  const { start, isPending } = useStartConversation();
  const { add, isAdding, dialog } = useAddProject(start);
  const busy = isPending || isAdding;
  return (
    <>
      <Button className="mt-4 phone:min-h-11" disabled={busy} aria-busy={busy} onClick={add}>
        {busy ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
        {t("conversation.newConversation.addProject", "Add a project…")}
      </Button>
      {dialog}
    </>
  );
}
