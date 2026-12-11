import type { MeshNode } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { CodeLifetimeBar, CopyIconButton } from "@/components/remote/remote-ui";
import { useNow } from "@/hooks/useNow";
import { formatElapsed } from "@/lib/format-elapsed";
import { useUiTranslation } from "@/lib/i18n/ui";
import { CopyableCommand } from "./CopyableCommand";
import { PairSuccessNotice } from "./PairNotices";
import { joinedWith, type MintedCode } from "./share-code";

/**
 * The code to paste on the other machine, its life running out, the same
 * code as a `cadencr pair --join` command for a headless machine, and the
 * machine that joined with it once one did. The list is read often while
 * the code waits (`PairedMachinesGroup`), so the join shows within seconds.
 */
export function MachineCodeCard({
  minted,
  nodes,
  onRenew,
}: {
  minted: MintedCode;
  nodes: MeshNode[];
  onRenew: () => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const joined = joinedWith(minted, nodes);
  // Expiry only moves one way: once used up, the card stops ticking.
  const now = useNow(!joined && minted.expiresAt > Date.now());
  const remainingMs = Math.max(0, minted.expiresAt - now);
  const expired = remainingMs === 0;

  if (joined) {
    return (
      <PairSuccessNotice>
        <p className="text-sm">
          {t("settings.machines.add.share.joined", "{{name}} is now paired with this machine.", {
            name: joined.name,
          })}
        </p>
      </PairSuccessNotice>
    );
  }
  if (expired) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {t("settings.machines.add.share.expired", "This code expired before it was used.")}
        </p>
        <Button size="sm" onClick={onRenew}>
          {t("settings.machines.add.share.renew", "Make a new code")}
        </Button>
      </div>
    );
  }
  const { code } = minted.pairing;
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <p className="text-xs text-muted-foreground">
          {t(
            "settings.machines.add.share.instructions",
            "On the other machine, open Settings › Machines › Add a machine › Join a machine, and paste this code. It works once.",
          )}
        </p>
        <div className="flex items-start gap-2 rounded-md border border-border bg-card px-3 py-2">
          <code className="min-w-0 flex-1 select-all break-all font-mono text-xs">{code}</code>
          <CopyIconButton
            value={code}
            successLabel={t("settings.machines.add.share.copied", "Code copied")}
          />
        </div>
        <CodeLifetimeBar
          remainingSecs={Math.round(remainingMs / 1000)}
          lifetimeSecs={minted.pairing.expires_in_secs}
          label={t("settings.machines.add.share.lifetime", "Time left to use the code")}
        />
        <p className="text-xs tabular-nums text-muted-foreground">
          {t("settings.machines.add.share.expiresIn", "Expires in {{time}}", {
            // Rounded up: a fresh 10-minute code reads 10:00, an expiring one 0:01.
            time: formatElapsed(Math.ceil(remainingMs / 1000) * 1000),
          })}
        </p>
      </div>
      <CopyableCommand
        label={t(
          "settings.machines.add.share.headless",
          "The other machine is a cadencr serve server? Run this on it:",
        )}
        command={`cadencr pair --join ${code}`}
      />
    </div>
  );
}
