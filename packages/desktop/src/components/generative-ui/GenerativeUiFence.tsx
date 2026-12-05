import { memo, useCallback, useMemo, type ReactElement } from "react";
import { SlidersHorizontalIcon } from "lucide-react";
import {
  useConversationUiActions,
  type ConversationUiActions,
} from "@/components/generative-ui/ConversationUiActionsContext";
import { GenerativeUiWidget } from "@/components/generative-ui/GenerativeUiWidget";
import { VisualChrome, VisualSourceBlock } from "@/components/visuals/VisualChrome";
import { VisualError, VisualLoading, VISUAL_BLOCK_MARGIN } from "@/components/visuals/VisualStatus";
import { parseUiSpec } from "@/lib/generative-ui/spec-parse";
import { useUiTranslation } from "@/lib/i18n/ui";
import { openVisualFullscreen } from "@/stores/visual-fullscreen-store";

interface GenerativeUiFenceProps {
  code: string;
  /** The fence is still being written: render what has arrived, read-only. */
  streaming?: boolean;
  /** `inline` sits in a reply with its chrome; `fullscreen` and `bare` (a gate) draw the widget alone. */
  variant?: "inline" | "fullscreen" | "bare";
  /**
   * The full-screen view renders outside the conversation, so the actions it
   * was opened with travel with it. `undefined` reads the conversation's.
   */
  actions?: ConversationUiActions | null;
}

const ICON = <SlidersHorizontalIcon className="size-3" />;

/**
 * A ` ```cadencr-ui ` fence: the agent's interactive UI, drawn natively and
 * progressively while it streams, with its JSON source and full screen one
 * click away (`VisualChrome`). A spec that cannot be read shows why above
 * its source instead of breaking the reply.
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
  const label = t("conversation.stream.visual.interactiveUi", "Interactive UI");
  const expand = useCallback(
    () => openVisualFullscreen({ kind: "cadencr-ui", code, actions }),
    [actions, code],
  );

  if (parsed.status === "error") {
    return (
      <div className={VISUAL_BLOCK_MARGIN}>
        <VisualError message={parsed.message} />
        <VisualSourceBlock label={label} icon={ICON} code={code} sourceLanguage="json" />
      </div>
    );
  }
  const body =
    parsed.status === "empty" ? (
      <VisualLoading
        label={t("conversation.stream.visual.writingInteractiveUi", "Writing interactive UI…")}
      />
    ) : (
      <GenerativeUiWidget
        spec={parsed.spec}
        code={code}
        issues={parsed.issues}
        streaming={streaming}
        actions={actions}
      />
    );
  if (variant !== "inline") return body;
  return (
    <VisualChrome
      label={label}
      icon={ICON}
      code={code}
      sourceLanguage="json"
      onExpand={streaming || parsed.status !== "ok" ? undefined : expand}
    >
      {body}
    </VisualChrome>
  );
}

export default memo(GenerativeUiFence);
