import { useCallback, useState } from "react";

import { useLinkPullRequest } from "@/api/generated";
import { apiErrorCode, toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";

/** A pasted link must be one of this repository: the service compares them. */
const OTHER_REPOSITORY_CODE = "PR_OTHER_REPOSITORY";

/** Attaches a proposal by its number, or by the link it was read from. */
export function useAttachPullRequest(featureId: number, onAttached: () => void) {
  const { mutateAsync } = useLinkPullRequest();
  const [pending, setPending] = useState<number | null>(null);
  const attach = useCallback(
    async (number: number, link: string | null): Promise<void> => {
      setPending(number);
      try {
        await mutateAsync({ id: featureId, data: { pr_number: number, url: link } });
        onAttached();
      } catch (error) {
        const elsewhere = apiErrorCode(error) === OTHER_REPOSITORY_CODE;
        toastError(
          elsewhere ? null : error,
          elsewhere
            ? translateUi(
                "workspace.git.pullRequestPicker.otherRepository",
                "This link belongs to another repository.",
              )
            : translateUi("workspace.git.pullRequestPicker.attachFailed", "Could not attach it."),
          { featureId },
        );
      } finally {
        setPending(null);
      }
    },
    [featureId, mutateAsync, onAttached],
  );
  return { attach, pending };
}
