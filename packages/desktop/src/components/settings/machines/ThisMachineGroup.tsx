import { useId } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { getGetSelfNodeQueryKey, useUpdateSelfNode, type NodeInfo } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSyncedSettingInput } from "@/hooks/useSyncedSettingInput";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { SETTINGS_ANCHORS } from "../settings-anchor-ids";
import { SettingsGroup } from "../SettingsGroup";
import { SettingsRow } from "../SettingsRow";
import { operatingSystemLabel } from "./machine-labels";

/** Mirrors the service's `MAX_NAME_CHARS`. */
const MAX_NAME_CHARS = 64;

/** "Cette machine": its name (editable), platform, version and identifier. */
export function ThisMachineGroup({ node }: { node: NodeInfo }): React.JSX.Element {
  const { t } = useUiTranslation();
  const mono = "font-mono text-xs text-muted-foreground";
  return (
    <SettingsGroup
      id={SETTINGS_ANCHORS.machineName}
      title={t("settings.machines.self.title", "This machine")}
    >
      <MachineNameRow name={node.name} />
      <SettingsRow
        divided
        label={t("settings.machines.self.system", "System")}
        description={
          node.headless
            ? t("settings.machines.self.headless", "Runs headless, with cadencr serve.")
            : t("settings.machines.self.desktop", "Runs the CadencR desktop app.")
        }
        control={
          <span className={mono}>
            {operatingSystemLabel(node.os, t)} · {node.arch}
          </span>
        }
      />
      <SettingsRow
        divided
        label={t("settings.machines.self.version", "CadencR version")}
        control={<span className={mono}>{node.cadencr_version}</span>}
      />
      <SettingsRow
        divided
        label={t("settings.machines.self.identifier", "Identifier")}
        description={t(
          "settings.machines.self.identifierDescription",
          "Names this machine for your other machines; it never changes.",
        )}
        control={<span className={`${mono} select-all`}>{node.id}</span>}
      />
    </SettingsGroup>
  );
}

function MachineNameRow({ name }: { name: string }): React.JSX.Element {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const inputId = useId();
  // Follows the saved name (a save, another window) without clobbering typing.
  const draft = useSyncedSettingInput(name, "machine-name");
  const rename = useUpdateSelfNode({
    mutation: {
      onSuccess: (node) => {
        queryClient.setQueryData(getGetSelfNodeQueryKey(), node);
        // Show the saved name: the service trims, and an emptied field comes
        // back as the computer's own name, possibly the one already shown.
        draft.setValue(node.name);
      },
      onError: (error) =>
        toast.error(t("settings.machines.name.saveError", "Could not rename this machine"), {
          description: apiErrorMessage(error, t("settings.machines.unknownError", "unknown error")),
        }),
    },
  });
  const dirty = draft.value.trim() !== name;
  const save = () => {
    if (dirty && !rename.isPending) rename.mutate({ data: { name: draft.value } });
  };
  return (
    <SettingsRow
      htmlFor={inputId}
      label={t("settings.machines.name.label", "Name")}
      description={t(
        "settings.machines.name.description",
        "Your other machines and paired devices show this name. Leave it empty to use this computer's own name.",
      )}
      control={
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Input
            id={inputId}
            value={draft.value}
            maxLength={MAX_NAME_CHARS}
            disabled={rename.isPending}
            placeholder={t("settings.machines.name.placeholder", "This computer's name")}
            onChange={(event) => draft.setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && dirty) {
                event.stopPropagation();
                draft.revert();
              }
            }}
            className="h-8 w-60"
          />
          {dirty || rename.isPending ? (
            <Button type="submit" size="sm" disabled={rename.isPending}>
              {rename.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t("settings.machines.name.save", "Save")}
            </Button>
          ) : null}
        </form>
      }
    />
  );
}
