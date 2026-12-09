import { memo, useMemo, type ReactElement } from "react";
import { SlidersHorizontalIcon } from "lucide-react";
import {
  useConversationUiActions,
  type ConversationUiActions,
} from "@/components/generative-ui/ConversationUiActionsContext";
import { GenerativeUiWidget } from "@/components/generative-ui/GenerativeUiWidget";
import { VisualSourceBlock } from "@/components/visuals/VisualChrome";
import { VisualError, VisualLoading, VISUAL_BLOCK_MARGIN } from "@/components/visuals/VisualStatus";
import { parseUiSpec } from "@/lib/generative-ui/spec-parse";
import { useUiTranslation } from "@/lib/i18n/ui";

interface GenerativeUiFenceProps {
  code: string;
  /** The fence is still being written: render what has arrived, read-only. */
  streaming?: boolean;
  /** `inline` sits in a reply with its vertical rhythm margin; `bare` (a gate) draws the widget alone. */
  variant?: "inline" | "bare";
  /**
   * Override the conversation's actions (e.g. a `project_ask_ui` gate).
   * `undefined` reads the conversation's context.
   */
  actions?: ConversationUiActions | null;
}

const ICON = <SlidersHorizontalIcon className="size-3" />;

/**
 * A ` ```cadencr-ui ` fence: the agent's interactive UI, drawn natively and
 * progressively while it streams directly on the transcript without visual
 * chrome or outer frame. A spec that cannot be read shows why above its source
 * instead of breaking the reply.
 */
function GenerativeUiFence({
  code,
  streaming = false,
  variant = "inline",
  actions: actionsOverride,
}: GenerativeUiFenceProps): ReactElement {
  const { t } = useUiTranslation();
  const actions = useConversationUiActions(actionsOverride);
  const parsed = useMemo(() => parseUiSpec(code, streaming), [code, streaming]);
  const margin = variant === "inline" ? VISUAL_BLOCK_MARGIN : undefined;

  if (parsed.status === "error") {
    const label = t("conversation.stream.visual.interactiveUi", "Interactive UI");
    return (
      <div className={margin}>
        <VisualError message={parsed.message} />
        <VisualSourceBlock label={label} icon={ICON} code={code} sourceLanguage="json" />
      </div>
    );
  }
  if (parsed.status === "empty") {
    return (
      <VisualLoading
        label={t("conversation.stream.visual.writingInteractiveUi", "Writing interactive UI…")}
      />
    );
  }
  return (
    <GenerativeUiWidget
      spec={parsed.spec}
      code={code}
      issues={parsed.issues}
      streaming={streaming}
      actions={actions}
      className={margin}
    />
  );
}

export default memo(GenerativeUiFence);
