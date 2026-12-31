import { useState, type DragEvent, type ReactElement } from "react";
import { GripVerticalIcon, SlidersHorizontalIcon } from "lucide-react";
import { MoveButtons } from "@/components/MoveButtons";
import {
  AdaptivePopover,
  AdaptivePopoverContent,
  AdaptivePopoverTrigger,
} from "@/components/PhoneSheetMenu";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { TOOL_BUTTON_CLASS } from "@/components/view-tabs/tool-button";
import type { HomeSections } from "@/hooks/useHomeSections";
import { dropPositionOf, leavesTarget } from "@/hooks/useRowReorder";
import { FIRST_SECTION, type HomeSectionId } from "@/lib/home/home-sections";
import { useUiTranslation } from "@/lib/i18n/ui";
import { moveWithinGroup, type DropPosition } from "@/lib/sidebar-manual-order";
import { shiftSection } from "@/lib/sidebar-sections";
import { cn } from "@/lib/utils";
import { HOME_SECTION_META } from "./home-section-meta";

/** Never `text/plain`, so a drop into an editor inserts nothing. */
const DRAG_TYPE = "application/x-cadencr-home-section";

/** The choice of what Home shows, and in which order, for every conversation. */
export function HomeCustomize({ sections }: { sections: HomeSections }): ReactElement {
  const { t } = useUiTranslation();
  const title = t("workspace.home.customize.title", "Customize Home");
  return (
    <AdaptivePopover>
      <AdaptivePopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className={cn(TOOL_BUTTON_CLASS, "shrink-0 phone:size-11")}
          aria-label={title}
          title={title}
        >
          <SlidersHorizontalIcon className="size-3.5" />
        </Button>
      </AdaptivePopoverTrigger>
      <AdaptivePopoverContent align="end" className="w-80 p-0" sheetTitle={title}>
        <div className="flex items-center justify-between border-b px-3 py-2 phone:hidden">
          <p className="text-xs font-medium">{title}</p>
        </div>
        <SectionList sections={sections} />
        <div className="flex items-center justify-between gap-3 border-t px-3 py-2">
          <p className="text-[11px] leading-4 text-muted-foreground">
            {t("workspace.home.customize.scope", "Applies to every conversation.")}
          </p>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={sections.isSaving}
            onClick={sections.reset}
          >
            {t("common.reset", "Reset")}
          </Button>
        </div>
      </AdaptivePopoverContent>
    </AdaptivePopover>
  );
}

function SectionList({ sections }: { sections: HomeSections }): ReactElement {
  const { t } = useUiTranslation();
  const { order, hidden, setOrder, setShown } = sections;
  const [dragged, setDragged] = useState<HomeSectionId | null>(null);
  return (
    <ol
      aria-label={t("workspace.home.customize.sections", "Sections of Home")}
      className="max-h-[min(28rem,60vh)] overflow-y-auto p-1 phone:max-h-none"
    >
      {order.map((id, index) => (
        <SectionItem
          key={id}
          id={id}
          order={order}
          fixed={id === FIRST_SECTION}
          first={index === order.indexOf(FIRST_SECTION) + 1}
          last={index === order.length - 1}
          shown={!hidden.has(id)}
          dragged={dragged}
          onDrag={setDragged}
          onMove={(next) => next && setOrder(next)}
          onShow={(shown) => setShown(id, shown)}
        />
      ))}
    </ol>
  );
}

function SectionItem({
  id,
  order,
  fixed,
  first,
  last,
  shown,
  dragged,
  onDrag,
  onMove,
  onShow,
}: {
  id: HomeSectionId;
  order: readonly HomeSectionId[];
  /** Keeps its place: only shown or hidden. */
  fixed: boolean;
  first: boolean;
  last: boolean;
  shown: boolean;
  /** The section being dragged: `dragover` cannot read the payload. */
  dragged: HomeSectionId | null;
  onDrag: (id: HomeSectionId | null) => void;
  onMove: (next: readonly HomeSectionId[] | null) => void;
  onShow: (shown: boolean) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { label, Icon } = HOME_SECTION_META[id];
  const [drop, setDrop] = useState<DropPosition | null>(null);
  const landing = (event: DragEvent<HTMLElement>): readonly HomeSectionId[] | null =>
    dragged && !fixed ? moveWithinGroup(order, dragged, id, dropPositionOf(event)) : null;
  return (
    <li
      draggable={!fixed}
      data-home-option={id}
      data-section-drop={drop ?? undefined}
      data-section-dragging={dragged === id ? "" : undefined}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(DRAG_TYPE, id);
        onDrag(id);
      }}
      onDragEnd={() => onDrag(null)}
      onDragOver={(event) => {
        if (!dragged) return;
        event.preventDefault();
        setDrop(landing(event) ? dropPositionOf(event) : null);
      }}
      onDragLeave={(event) => leavesTarget(event) && setDrop(null)}
      onDrop={(event) => {
        event.preventDefault();
        setDrop(null);
        onMove(landing(event));
      }}
      className="group/option relative flex h-8 items-center gap-1.5 rounded-md pr-2 pl-1 text-xs hover:bg-foreground/[0.04] phone:h-11"
    >
      <GripVerticalIcon
        aria-hidden
        className={cn(
          "size-3.5 shrink-0 cursor-grab text-muted-foreground/60",
          fixed && "invisible",
        )}
      />
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className={cn("min-w-0 flex-1 truncate", !shown && "text-muted-foreground")}>
        {label}
      </span>
      {!fixed && (
        <span className="flex shrink-0 opacity-0 transition-opacity duration-150 group-focus-within/option:opacity-100 group-hover/option:opacity-100 phone:opacity-100">
          <MoveButtons
            label={label}
            order={order}
            first={first}
            last={last}
            onMove={(direction) => onMove(shiftSection(order, id, direction))}
          />
        </span>
      )}
      <Switch
        size="sm"
        className="phone:hit-area"
        checked={shown}
        onCheckedChange={onShow}
        aria-label={t("workspace.home.customize.show", "Show {{section}}", { section: label })}
      />
    </li>
  );
}
