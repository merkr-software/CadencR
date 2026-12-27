import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, useCallback } from "react";
import { LayoutDashboardIcon } from "lucide-react";
import { VisualChrome } from "@/components/visuals/VisualChrome";
import {
  useConversationUiActions,
  type ConversationUiActions,
} from "@/components/generative-ui/ConversationUiActionsContext";
import { openWorkspaceFile } from "@/components/generative-ui/widget-actions";
import type { VisualAction } from "@/components/visuals/useVisualFrameLifecycle";
import { VisualFrame } from "@/components/visuals/VisualFrame";
import { useVisualTheme } from "@/lib/visuals/live-theme";
import { openVisualFullscreen } from "@/stores/visual-fullscreen-store";

interface HtmlVisualProps {
  code: string;
  variant?: "inline" | "fullscreen";
  onEscape?: () => void;
  /** Another name its height is remembered under, for what holds its place before `code` is known. */
  heightAlias?: string;
  /** The full-screen view's conversation actions; `undefined` reads the conversation's. */
  actions?: ConversationUiActions | null;
}

/**
 * A ` ```cadencr-html ` fence: the agent's visual, sandboxed, with its source
 * one click away. `window.cadencr.openFile` opens a file of the
 * conversation's workspace; a visual never answers the agent.
 */
const HtmlVisual = memo(function HtmlVisual({
  code,
  variant = "inline",
  onEscape,
  heightAlias,
  actions: actionsOverride,
}: HtmlVisualProps) {
  const { t } = useUiTranslation();
  const theme = useVisualTheme();
  const actions = useConversationUiActions(actionsOverride);
  const expand = useCallback(
    () => openVisualFullscreen({ kind: "cadencr-html", code, actions }),
    [actions, code],
  );
  const onAction = useCallback(
    (action: VisualAction) => openWorkspaceFile(actions, action.params, t),
    [actions, t],
  );
  // The sandbox shell takes one document per load, so a new theme (canvas
  // libraries bake colors in at draw time) or a new source gets a new frame.
  const frame = (
    <VisualFrame
      key={`${theme.key}\n${code}`}
      html={code}
      theme={theme}
      variant={variant}
      heightAlias={heightAlias}
      onEscape={onEscape}
      onAction={onAction}
    />
  );

  if (variant === "fullscreen") return frame;

  return (
    <VisualChrome
      label={t("conversation.stream.visual.visual", "Visual")}
      icon={<LayoutDashboardIcon className="size-3" />}
      code={code}
      sourceLanguage="html"
      onExpand={expand}
    >
      {frame}
    </VisualChrome>
  );
});

export default HtmlVisual;
