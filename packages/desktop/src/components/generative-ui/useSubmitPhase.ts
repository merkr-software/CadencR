import { useCallback, useRef, useState } from "react";
import { useLatestRef } from "@/hooks/useLatestRef";
import { lockingSubmission, type WidgetSubmission } from "@/lib/generative-ui/ui-state-store";
import { apiErrorMessage } from "@/lib/api-errors";

/**
 * A press's answer: on its way, then settled. `sent` keeps the widget locked
 * while the transcript holds nothing newer than `answer` (a gate, whose card
 * closes instead); a newer answer (its echo, later marked undelivered) takes
 * over from there.
 */
type SendPhase =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent"; answer: WidgetSubmission | null };

const IDLE: SendPhase = { kind: "idle" };
const SENDING: SendPhase = { kind: "sending" };

/**
 * The send state of a widget's (or a visual's) answer, beside `submission`,
 * the answer the transcript holds for it. `run` sends once per press: the
 * widget is `held` (locked) from the press until the transcript's answer
 * takes over, and `sending` says so under it; a failed send unlocks it with
 * `error`.
 */
export function useSubmitPhase(submission: WidgetSubmission | null) {
  const [phase, setPhase] = useState<SendPhase>(IDLE);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const current = useLatestRef(submission);

  const run = useCallback(
    (send: () => Promise<void>, unknownError: string): void => {
      if (busy.current) return;
      busy.current = true;
      setPhase(SENDING);
      setError(null);
      send().then(
        () => {
          busy.current = false;
          setPhase({ kind: "sent", answer: current.current });
        },
        (sendError: unknown) => {
          busy.current = false;
          setPhase(IDLE);
          setError(apiErrorMessage(sendError, unknownError));
        },
      );
    },
    [current],
  );
  const isBusy = useCallback(() => busy.current, []);

  // A refused or unconfirmed answer never holds the widget: it can be sent again.
  const settledOn =
    phase.kind === "sent" &&
    phase.answer === submission &&
    (submission === null || lockingSubmission(submission) !== null);
  const held = phase.kind === "sending" || settledOn;
  const sending = held && lockingSubmission(submission) === null;
  return { held, sending, error, run, isBusy };
}
