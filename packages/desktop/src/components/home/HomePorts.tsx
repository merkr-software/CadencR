import type { ReactElement } from "react";
import type { AllocatedPort } from "@/api/generated";
import { CopyButton } from "@/components/CopyButton";
import { NO_PORTS, useFeaturePorts } from "@/hooks/useFeaturePorts";
import { portSourceLabel, portUrl } from "@/lib/feature-ports";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { HOME_META_CLASS, HOME_ROW_CLASS } from "./home-row";
import { HomeSection, type HomeSectionProps } from "./HomeSection";

/** What the conversation serves right now, one click from the built-in browser. */
export function HomePorts({ conversation, navigation }: HomeSectionProps): ReactElement {
  const { t } = useUiTranslation();
  const { featureId, active } = conversation;
  const ports = useFeaturePorts(false, active).get(featureId) ?? NO_PORTS;
  return (
    <HomeSection
      id="ports"
      count={ports.length > 1 ? ports.length : undefined}
      openLabel={t("workspace.home.ports.open", "Open the Browser tab")}
      onOpen={() => navigation.openTab("browser")}
    >
      <ul>
        {ports.map((port) => (
          <PortLine
            key={`${port.pid}-${port.port}`}
            port={port}
            onOpen={() => navigation.openPort(port.port)}
          />
        ))}
      </ul>
    </HomeSection>
  );
}

function PortLine({ port, onOpen }: { port: AllocatedPort; onOpen: () => void }): ReactElement {
  const { t } = useUiTranslation();
  const url = portUrl(port.port);
  return (
    <li className="relative">
      <button
        type="button"
        title={t("sidebar.featurePortsBadge.openUrl", "Open {{url}}", { url })}
        onClick={onOpen}
        className={cn(HOME_ROW_CLASS, "pr-9 phone:pr-12")}
      >
        <span aria-hidden className="grid size-4 shrink-0 place-items-center">
          <span className="size-2 rounded-full bg-[var(--acc-green)]" />
        </span>
        <span className="shrink-0 font-mono text-xs font-semibold">:{port.port}</span>
        <span className={cn("min-w-0 truncate", HOME_META_CLASS)}>
          {port.process} · {portSourceLabel(port)}
        </span>
      </button>
      <CopyButton
        text={url}
        label={t("sidebar.featurePortsBadge.copyUrl", "Copy {{url}}", { url })}
        iconClassName="size-3.5"
        className="absolute top-1/2 -right-1.5 size-6 -translate-y-1/2 phone:size-11"
      />
    </li>
  );
}
