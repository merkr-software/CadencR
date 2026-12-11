import { CopyIconButton } from "@/components/remote/remote-ui";
import { useUiTranslation } from "@/lib/i18n/ui";

/**
 * A command to run on a headless machine, in the code surface, with a copy
 * button. `label` says where and why to run it.
 */
export function CopyableCommand({
  label,
  command,
}: {
  label: string;
  command: string;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="flex items-center gap-2 rounded-md bg-[var(--code-bg)] px-3 py-2">
        <code className="min-w-0 flex-1 break-all font-mono text-xs text-[var(--code-fg)]">
          {command}
        </code>
        <CopyIconButton
          value={command}
          successLabel={t("settings.machines.add.commandCopied", "Command copied")}
        />
      </div>
    </div>
  );
}
