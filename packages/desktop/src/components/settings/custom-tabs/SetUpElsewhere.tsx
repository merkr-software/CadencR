import { useNavigate } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/ui";
import { SETTINGS_ANCHORS } from "../settings-anchor-ids";
import { settingsPageCopy, settingsPageMeta, type SettingsPageId } from "../settings-catalog";

/** The kinds whose settings live on another page of Settings. */
export type ElsewhereKind = "provider" | "theme" | "lsp";

const TARGETS: Record<ElsewhereKind, { page: SettingsPageId; section: string }> = {
  provider: { page: "providers", section: "providers" },
  theme: { page: "appearance", section: SETTINGS_ANCHORS.themeLibrary },
  lsp: { page: "editor", section: SETTINGS_ANCHORS.lsp },
};

/** The way to the settings page where a provider, a theme or a language server is set up. */
export function SetUpElsewhere({
  kind,
  name,
}: {
  kind: ElsewhereKind;
  name: string;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const { page: pageId, section } = TARGETS[kind];
  const page = settingsPageCopy(settingsPageMeta(pageId), t).label;
  return (
    <Button
      variant="ghost"
      size="xs"
      className="gap-1.5 text-muted-foreground"
      aria-label={t("customPlugins.card.setUpIn", "Set up {{name}} in {{page}}", { name, page })}
      onClick={() => void navigate({ to: "/settings", search: { section } })}
    >
      {page}
      <ArrowRight className="size-3.5" aria-hidden />
    </Button>
  );
}
