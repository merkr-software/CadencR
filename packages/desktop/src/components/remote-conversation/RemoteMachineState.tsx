import type { ReactElement, ReactNode } from "react";
import { Loader2, RotateCw, ServerOff, ShieldAlert, ShieldX, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/ui";
import { reloadDeviceBundle, retryMachine } from "@/lib/mesh/machine-registry";
import type { RemoteConversationState } from "./remote-conversation-state";

type Placeholder = Exclude<RemoteConversationState, { kind: "ready" }>;

/** A centered state where the transcript would be. */
export function Panel({
  icon,
  title,
  children,
  action,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}): ReactElement {
  return (
    <div
      role="status"
      className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center"
    >
      <span className="text-muted-foreground" aria-hidden>
        {icon}
      </span>
      <p className="text-sm font-medium text-foreground">{title}</p>
      {children ? <p className="max-w-sm text-xs text-muted-foreground">{children}</p> : null}
      {action ? <div className="mt-2 flex items-center gap-2">{action}</div> : null}
    </div>
  );
}

export function RetryButton({ onRetry }: { onRetry: () => void }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Button variant="outline" size="sm" onClick={onRetry}>
      <RotateCw className="size-3.5" aria-hidden />
      {t("mesh.conversation.retry", "Try again")}
    </Button>
  );
}

const ICON = "size-5";

/**
 * What stands in for the transcript while it cannot be shown: the machine is
 * being reached, is offline, refuses this device, or no longer runs the
 * conversation. Every state says what happened and, when it can help, retries.
 */
export function RemoteMachineState({ state }: { state: Placeholder }): ReactElement {
  const { t } = useUiTranslation();
  switch (state.kind) {
    case "finding_machine":
      return (
        <Panel
          icon={<Loader2 className={`${ICON} animate-spin`} />}
          title={t("mesh.conversation.finding", "Finding this machine…")}
        />
      );
    case "bundle_failed":
      return (
        <Panel
          icon={<TriangleAlert className={ICON} />}
          title={t("mesh.conversation.bundleFailed", "Your machines could not be listed")}
          action={<RetryButton onRetry={() => void reloadDeviceBundle()} />}
        >
          {state.message}
        </Panel>
      );
    case "unknown_machine":
      return (
        <Panel
          icon={<ServerOff className={ICON} />}
          title={t("mesh.conversation.unknownMachine", "This machine is not one of yours")}
        >
          {t(
            "mesh.conversation.unknownMachineHint",
            "It was removed from your machines, or this link comes from another device.",
          )}
        </Panel>
      );
    case "connecting":
      return (
        <Panel
          icon={<Loader2 className={`${ICON} animate-spin`} />}
          title={t("mesh.conversation.connecting", "Connecting to {{machine}}…", {
            machine: state.machine.name,
          })}
        />
      );
    case "offline":
      return (
        <Panel
          icon={<ServerOff className={ICON} />}
          title={t("mesh.conversation.offline", "{{machine}} is offline", {
            machine: state.machine.name,
          })}
          action={<RetryButton onRetry={() => retryMachine(state.machine.nodeId)} />}
        >
          {t(
            "mesh.conversation.offlineHint",
            "The conversation opens here once the machine is back.",
          )}
        </Panel>
      );
    case "cert_untrusted":
      return <CertificatePanel state={state} />;
    case "revoked":
      return (
        <Panel
          icon={<ShieldX className={ICON} />}
          title={t("mesh.conversation.revoked", "{{machine}} no longer accepts this device", {
            machine: state.machine.name,
          })}
        >
          {t("mesh.conversation.revokedHint", "Pair this device again from Settings › Machines.")}
        </Panel>
      );
    case "error":
      return (
        <Panel
          icon={<TriangleAlert className={ICON} />}
          title={t("mesh.conversation.error", "{{machine}} could not be reached", {
            machine: state.machine.name,
          })}
          action={<RetryButton onRetry={() => retryMachine(state.machine.nodeId)} />}
        >
          {state.problem?.message}
        </Panel>
      );
    case "not_found":
      return (
        <Panel
          icon={<ServerOff className={ICON} />}
          title={t(
            "mesh.conversation.notFound",
            "This conversation is no longer active on {{machine}}",
            { machine: state.machine.name },
          )}
        />
      );
  }
}

function CertificatePanel({
  state,
}: {
  state: Extract<Placeholder, { kind: "cert_untrusted" }>;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Panel
      icon={<ShieldAlert className={ICON} />}
      title={t("mesh.conversation.certificate", "Accept {{machine}}'s certificate", {
        machine: state.machine.name,
      })}
      action={
        <>
          {state.url ? (
            <Button variant="outline" size="sm" asChild>
              <a href={state.url} target="_blank" rel="noopener noreferrer">
                {t("mesh.conversation.openMachine", "Open {{machine}}", {
                  machine: state.machine.name,
                })}
              </a>
            </Button>
          ) : null}
          <RetryButton onRetry={() => retryMachine(state.machine.nodeId)} />
        </>
      }
    >
      {t(
        "mesh.conversation.certificateHint",
        "This browser does not trust the machine yet. Open it, accept its certificate, then come back and try again.",
      )}
    </Panel>
  );
}
