import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useUiTranslation } from "@/lib/i18n/ui";

/** The manifest bounds (`docs/CUSTOM_TABS.md` §3) the service checks the request against. */
export const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 280;

export function NameAndDescription({
  ids,
  name,
  description,
  disabled,
  onName,
  onDescription,
}: {
  ids: { name: string; description: string };
  name: string;
  description: string;
  disabled: boolean;
  onName: (value: string) => void;
  onDescription: (value: string) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor={ids.name} className="text-xs font-medium">
          {t("customTabs.createCustomTabDialog.name", "Name")}
        </label>
        <Input
          id={ids.name}
          autoFocus
          required
          value={name}
          onChange={(event) => onName(event.target.value)}
          placeholder={t("customPlugins.create.namePlaceholder", "Deployments")}
          maxLength={MAX_NAME_LENGTH}
          disabled={disabled}
        />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <label htmlFor={ids.description} className="text-xs font-medium">
            {t("customTabs.createCustomTabDialog.description", "Description")}{" "}
            <span className="font-normal text-muted-foreground">
              {t("customTabs.createCustomTabDialog.optional", "(optional)")}
            </span>
          </label>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {description.length}/{MAX_DESCRIPTION_LENGTH}
          </span>
        </div>
        <Textarea
          id={ids.description}
          value={description}
          onChange={(event) => onDescription(event.target.value)}
          placeholder={t(
            "customPlugins.create.descriptionPlaceholder",
            "What the plugin adds, in one sentence.",
          )}
          maxLength={MAX_DESCRIPTION_LENGTH}
          rows={2}
          disabled={disabled}
          className="resize-none"
        />
      </div>
    </div>
  );
}
