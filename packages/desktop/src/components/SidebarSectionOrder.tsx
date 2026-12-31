import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import type { ReactElement } from "react";
import {
  Folder,
  GripVertical,
  HistoryIcon,
  InboxIcon,
  LoaderIcon,
  PencilLineIcon,
  PinIcon,
  type LucideIcon,
} from "lucide-react";
import { MoveButtons } from "@/components/MoveButtons";
import type { SidebarDisplayForm } from "@/components/SidebarDisplayOptions";
import { useSetSidebarSectionOrder, useSidebarSectionReorder } from "@/hooks/useSidebarSections";
import type { SidebarConfig, SidebarSectionId } from "@/lib/sidebar-config";
import { shiftSection } from "@/lib/sidebar-sections";
import { cn } from "@/lib/utils";

export function sectionOrderDescription(): string {
  return translateUi(
    "sidebar.displayOptions.sectionOrderDescription",
    "The order of the blocks and the project list, top to bottom. Drag a section here or by its header in the sidebar.",
  );
}

interface SectionMeta {
  label: string;
  icon: LucideIcon;
  /** The switch that shows the block, for the ones that can be turned off. */
  shownBy?: "forMe" | "workingBlock" | "recentBlock";
}

const SECTION_META: Record<SidebarSectionId, SectionMeta> = {
  drafts: {
    get label() {
      return translateUi("sidebar.drafts.title", "Drafts");
    },
    icon: PencilLineIcon,
  },
  "for-me": {
    get label() {
      return translateUi("sidebar.sectionOrder.forme.forMe.label", "For me");
    },
    icon: InboxIcon,
    shownBy: "forMe",
  },
  working: {
    get label() {
      return translateUi("sidebar.sectionOrder.working.inProgress.label", "In progress");
    },
    icon: LoaderIcon,
    shownBy: "workingBlock",
  },
  recent: {
    get label() {
      return translateUi("sidebar.sectionOrder.recent.recent.label", "Recent");
    },
    icon: HistoryIcon,
    shownBy: "recentBlock",
  },
  pinned: {
    get label() {
      return translateUi("sidebar.sectionOrder.pinned.pinned.label", "Pinned");
    },
    icon: PinIcon,
  },
  projects: {
    get label() {
      return translateUi("sidebar.sectionOrder.projects.projects.label", "Projects");
    },
    icon: Folder,
  },
};

/**
 * "Block order": every section of the sidebar in its current order, each
 * movable by dragging or by its arrow buttons. Blocks turned off keep their
 * place, marked Off, so turning one back on puts it where it was.
 */
export function SidebarSectionOrderList({ form }: { form: SidebarDisplayForm }): ReactElement {
  const { t } = useUiTranslation();
  const order = form.config.sectionOrder;
  return (
    <ol
      aria-label={t("sidebar.displayOptions.blockOrder", "Block order")}
      className="flex flex-col overflow-hidden rounded-md border border-border/60"
    >
      {order.map((id, index) => (
        <SectionOrderItem
          key={id}
          id={id}
          order={order}
          first={index === 0}
          last={index === order.length - 1}
          off={isOff(form.config, id)}
        />
      ))}
    </ol>
  );
}

function isOff(config: SidebarConfig, id: SidebarSectionId): boolean {
  const shownBy = SECTION_META[id].shownBy;
  return shownBy !== undefined && !config[shownBy];
}

function SectionOrderItem({
  id,
  order,
  first,
  last,
  off,
}: {
  id: SidebarSectionId;
  order: readonly SidebarSectionId[];
  first: boolean;
  last: boolean;
  off: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { label, icon: Icon } = SECTION_META[id];
  const reorder = useSidebarSectionReorder(id);
  const setOrder = useSetSidebarSectionOrder();
  return (
    <li
      {...reorder.handle}
      {...reorder.target}
      className={cn(
        "relative flex h-8 items-center gap-1.5 bg-background/40 pl-1 pr-0.5 text-xs",
        "not-last:border-b not-last:border-border/50",
      )}
    >
      <GripVertical aria-hidden className="size-3.5 shrink-0 cursor-grab text-muted-foreground" />
      <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <span className={cn("min-w-0 flex-1 truncate", off && "text-muted-foreground")}>{label}</span>
      {off && (
        <span className="shrink-0 text-[10px] text-muted-foreground">
          {t("sidebar.sectionOrder.off", "Off")}
        </span>
      )}
      <MoveButtons
        label={label}
        order={order}
        first={first}
        last={last}
        onMove={(direction) => setOrder(shiftSection(order, id, direction))}
      />
    </li>
  );
}
