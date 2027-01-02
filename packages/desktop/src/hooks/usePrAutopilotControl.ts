import {
  useEnablePrAutopilot,
  useResumePrAutopilot,
  useStopPrAutopilot,
  type PrAutopilot,
} from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { toast } from "@/lib/toast";
import { refreshPrAutopilots } from "@/stores/pr-autopilot-store";

export interface PrAutopilotControl {
  /** Until the list says what the service made of it. */
  isPending: boolean;
  enable: () => void;
  stop: () => void;
  resume: () => void;
}

/** Turning the follow-up of a pull request on and off, and starting it over. */
export function usePrAutopilotControl(
  featureId: number,
  prNumber: number,
  autopilot: PrAutopilot | undefined,
): PrAutopilotControl {
  const { t } = useUiTranslation();
  const failed = (error: unknown): void => {
    toast.error(t("prAutopilot.changeFailed", "Couldn't change the pull request's follow-up"), {
      description: apiErrorMessage(error, String(error)),
    });
  };
  const mutation = {
    onError: failed,
    // The switch waits for the list, which alone says where things stand.
    onSettled: refreshPrAutopilots,
  };
  const enabling = useEnablePrAutopilot({ mutation });
  const resuming = useResumePrAutopilot({ mutation });
  const stopping = useStopPrAutopilot({
    mutation: {
      ...mutation,
      onSuccess: () => {
        if (autopilot?.state !== "fixing") return;
        toast.info(t("prAutopilot.turnGoesOn", "The agent finishes the turn it is on"), {
          description: t(
            "prAutopilot.turnGoesOnDescription",
            "It won't be sent back after that. Stop it from the conversation if you need to.",
          ),
        });
      },
    },
  });
  return {
    isPending: enabling.isPending || resuming.isPending || stopping.isPending,
    enable: () => enabling.mutate({ featureId, data: { pr_number: prNumber } }),
    stop: () => stopping.mutate({ featureId }),
    resume: () => resuming.mutate({ featureId }),
  };
}
