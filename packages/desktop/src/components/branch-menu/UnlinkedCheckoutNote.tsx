import { useUiTranslation, translateUi } from "@/lib/i18n/ui";
import type { ReactElement } from "react";
import { LinkIcon, Loader2Icon } from "lucide-react";

import { useLinkFeatureBranch } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { toastError } from "@/lib/api-errors";
import { DETACHED_HEAD } from "./thread-branches";

/**
 * Under the checkout's name when it is not one of the conversation's branches:
 * the trunk, or a branch another conversation moved the project directory to.
 * It says why the branch has no target or pull request here, and links it.
 */
export function UnlinkedCheckoutNote({
  featureId,
  name,
}: {
  featureId: number;
  name: string;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div
      data-thread-checkout={name}
      className="flex flex-wrap items-center gap-x-2 text-muted-foreground"
    >
      <p>
        {t(
          "workspace.git.unlinkedCheckoutRow.notOneOfThisConversationSBranches",
          "Not one of this conversation's branches",
        )}
      </p>
      {name !== DETACHED_HEAD && <LinkCheckoutButton featureId={featureId} name={name} />}
    </div>
  );
}

function LinkCheckoutButton({
  featureId,
  name,
}: {
  featureId: number;
  name: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const { mutate, isPending } = useLinkFeatureBranch({
    mutation: {
      onError: (error) =>
        toastError(
          error,
          translateUi(
            "workspace.git.unlinkedCheckoutRow.failedToLinkTheBranch",
            "Failed to link the branch.",
          ),
          { featureId },
        ),
    },
  });
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className="phone:h-11 phone:has-[>svg]:px-3"
      aria-label={t(
        "workspace.git.unlinkedCheckoutRow.linkBranchToThisConversation",
        "Link {{branch}} to this conversation",
        { branch: name },
      )}
      disabled={isPending}
      onClick={() => mutate({ id: featureId, data: { branch: name } })}
    >
      {isPending ? <Loader2Icon className="animate-spin" /> : <LinkIcon />}
      {t("workspace.git.unlinkedCheckoutRow.link", "Link")}
    </Button>
  );
}
