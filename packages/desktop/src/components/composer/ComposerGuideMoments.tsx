import { memo, type ReactElement } from "react";
import { COUNCIL_COMMAND } from "@/lib/guides/catalog/start-guides";
import { useGuideMoment, useOnConversationPage } from "@/lib/guides/useGuideMoment";
import { useCadencrSkillsEnabled } from "@/lib/mcp-settings";
import type { SlashCommand } from "@/lib/slash-command";

/** The guides about the composer, each while what it explains is on the conversation's page. */
export const ComposerGuideMoments = memo(function ComposerGuideMoments({
  isFirstPrompt,
  isRunning,
  canSteer,
  hasFullSyntax,
  commands,
}: {
  isFirstPrompt: boolean;
  isRunning: boolean;
  /** The agent reads a message while it works, instead of leaving it in the queue. */
  canSteer: boolean;
  /** `@` and `@@` find something here, and `/` lists the skills too. */
  hasFullSyntax: boolean;
  /** What can be called in this composer. */
  commands: readonly SlashCommand[] | undefined;
}): ReactElement {
  const { isOnConversationPage, ref } = useOnConversationPage();
  const starts = isOnConversationPage && isFirstPrompt;
  const rests = isOnConversationPage && !isFirstPrompt && !isRunning;
  useGuideMoment("mode-model", starts);
  useGuideMoment("steer", isOnConversationPage && isRunning && canSteer);
  // Once the user has had an answer.
  useGuideMoment("tabs", rests);
  useGuideMoment("prompt-syntax", rests && hasFullSyntax);
  const hasCouncil = commands?.some(({ name }) => name === COUNCIL_COMMAND) === true;
  return (
    <span ref={ref} aria-hidden className="absolute size-0">
      {starts && hasCouncil && <CouncilMoment />}
    </span>
  );
});

/** Apart, so that a composer without the skill reads no setting. */
function CouncilMoment(): null {
  useGuideMoment("council", useCadencrSkillsEnabled());
  return null;
}
