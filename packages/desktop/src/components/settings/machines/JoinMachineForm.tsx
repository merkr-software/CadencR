import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { getListMeshNodesQueryKey, usePairMachine, type MeshNode } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useUiTranslation } from "@/lib/i18n/ui";
import { operatingSystemLabel } from "./machine-labels";
import { CopyableCommand } from "./CopyableCommand";
import { PairFailureNotice, PairSuccessNotice } from "./PairNotices";
import { pairFailure } from "./pair-errors";

/**
 * "Join a machine": paste the code the other machine made
 * (`POST /api/mesh/pair`). This machine calls the other one, so its own
 * remote access may stay off. Success names the machine now paired.
 */
export function JoinMachineForm({
  onDone,
  onPaired,
}: {
  onDone: () => void;
  /** The machine now paired, as soon as the service answers. */
  onPaired: (node: MeshNode) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const fieldId = useId();
  const [code, setCode] = useState("");
  // Pairing can take up to 45 s (the service's deadline; the request waits
  // 60 s for its answer): the dialog may be closed meanwhile.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const pair = usePairMachine({
    mutation: {
      onSuccess: (node) => {
        onPaired(node);
        return queryClient.invalidateQueries({ queryKey: getListMeshNodesQueryKey() });
      },
      // Shown below while the form is on screen; a toast once it is gone.
      onError: (error) => {
        if (mounted.current) return;
        const failure = pairFailure(error, t);
        toast.error(failure.title, { description: failure.action });
      },
    },
  });
  const trimmed = code.trim();

  if (pair.isSuccess) return <Joined node={pair.data} onDone={onDone} />;

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed && !pair.isPending) pair.mutate({ data: { code: trimmed } });
      }}
    >
      <div className="space-y-1.5">
        <label htmlFor={fieldId} className="text-xs text-muted-foreground">
          {t(
            "settings.machines.add.join.instructions",
            "On the other machine, open Settings › Machines › Add a machine › Add this machine to another, copy its code and paste it here.",
          )}
        </label>
        <Textarea
          id={fieldId}
          value={code}
          rows={3}
          disabled={pair.isPending}
          spellCheck={false}
          autoComplete="off"
          placeholder="cadencr-machine:…"
          aria-invalid={pair.isError}
          onChange={(event) => setCode(event.target.value)}
          className="font-mono text-xs md:text-xs"
        />
      </div>
      {pair.isError ? <PairFailureNotice failure={pairFailure(pair.error, t)} /> : null}
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={!trimmed || pair.isPending}>
          {pair.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {pair.isPending
            ? t("settings.machines.add.join.pairing", "Pairing…")
            : t("settings.machines.add.join.submit", "Pair")}
        </Button>
        {pair.isPending ? (
          <span role="status" className="text-xs text-muted-foreground">
            {t(
              "settings.machines.add.join.progressMinute",
              "Reaching the other machine. This can take up to a minute.",
            )}
          </span>
        ) : null}
      </div>
      <CopyableCommand
        label={t(
          "settings.machines.add.join.headless",
          "The other machine is a cadencr serve server? Run this on it, then paste the code it prints:",
        )}
        command="cadencr pair --machine"
      />
    </form>
  );
}

function Joined({ node, onDone }: { node: MeshNode; onDone: () => void }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div className="space-y-4">
      <PairSuccessNotice>
        <p className="text-sm font-medium">
          {t("settings.machines.add.join.success", "Paired with {{name}}", { name: node.name })}
        </p>
        <p className="text-xs text-muted-foreground">
          {operatingSystemLabel(node.os, t)} · {node.arch} · CadencR {node.cadencr_version}
        </p>
      </PairSuccessNotice>
      <Button size="sm" onClick={onDone}>
        {t("settings.machines.add.join.done", "Done")}
      </Button>
    </div>
  );
}
