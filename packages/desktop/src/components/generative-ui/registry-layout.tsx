import { Children, useContext, useState, type ReactElement } from "react";
import { ChevronRightIcon } from "lucide-react";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  UiNestedCardContext,
  type UiComponentArgs,
} from "@/components/generative-ui/ui-interaction";
import { cn } from "@/lib/utils";
import { suppressAutoScrollPin } from "@/lib/agent-scroll-suppression";

const GAP = { none: "gap-0", xs: "gap-1", sm: "gap-2", md: "gap-3", lg: "gap-4" } as const;
const ALIGN = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  stretch: "items-stretch",
} as const;
const JUSTIFY = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
  between: "justify-between",
} as const;
// Columns follow the widget's width (its root is a size container), not the
// window's: a transcript beside an editor is narrow on a wide screen.
const COLUMNS = {
  1: "@md:grid-cols-1",
  2: "@md:grid-cols-2",
  3: "@md:grid-cols-3",
  4: "@md:grid-cols-4",
} as const;

export function UiStack({ props, children }: UiComponentArgs<"Stack">): ReactElement {
  const horizontal = props.direction === "horizontal";
  return (
    <div
      className={cn(
        "flex min-w-0",
        horizontal ? "flex-row" : "flex-col",
        GAP[props.gap ?? (horizontal ? "sm" : "md")],
        ALIGN[props.align ?? (horizontal ? "center" : "stretch")],
        JUSTIFY[props.justify ?? "start"],
        (props.wrap ?? horizontal) && "flex-wrap",
      )}
    >
      {children}
    </div>
  );
}

export function UiGrid({ props, children }: UiComponentArgs<"Grid">): ReactElement {
  const columns = (props.columns ?? 2) as keyof typeof COLUMNS;
  return (
    <div className={cn("grid min-w-0 grid-cols-1", COLUMNS[columns], GAP[props.gap ?? "md"])}>
      {children}
    </div>
  );
}

export function UiCard({ props, children }: UiComponentArgs<"Card">): ReactElement {
  const nested = useContext(UiNestedCardContext);
  return (
    <section
      className={cn("flex min-w-0 flex-col gap-3", nested && "rounded-md border border-border p-3")}
    >
      {(props.title || props.description) && (
        <header className="flex flex-col gap-0.5">
          {props.title && <h3 className="text-sm font-semibold text-foreground">{props.title}</h3>}
          {props.description && (
            <p className="text-xs whitespace-pre-wrap text-muted-foreground">{props.description}</p>
          )}
        </header>
      )}
      {nested ? (
        children
      ) : (
        <UiNestedCardContext.Provider value={true}>{children}</UiNestedCardContext.Provider>
      )}
    </section>
  );
}

export function UiCollapsible({ props, children }: UiComponentArgs<"Collapsible">): ReactElement {
  const [open, setOpen] = useState(props.defaultOpen ?? false);
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          // A fold the user drives: the transcript keeps its place.
          suppressAutoScrollPin();
          setOpen((current) => !current);
        }}
        className="flex w-full items-center gap-1.5 rounded-sm py-1 text-left text-sm font-medium text-foreground outline-none hover:text-foreground/80 focus-visible:ring-[3px] focus-visible:ring-control-focus-ring"
      >
        <ChevronRightIcon
          className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
          aria-hidden
        />
        <span className="min-w-0 truncate">{props.title}</span>
      </button>
      <CollapsibleSection open={open}>
        <div className="flex flex-col gap-3 pt-2 pl-5">{children}</div>
      </CollapsibleSection>
    </div>
  );
}

export function UiTabs({ props, children }: UiComponentArgs<"Tabs">): ReactElement {
  const panels = Children.toArray(children);
  const first = props.tabs[0].value;
  const initial = props.tabs.some((tab) => tab.value === props.defaultValue)
    ? (props.defaultValue ?? first)
    : first;
  const [value, setValue] = useState(initial);
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        suppressAutoScrollPin();
        setValue(next);
      }}
      className="min-w-0 gap-3"
    >
      <TabsList className="max-w-full flex-wrap justify-start">
        {props.tabs.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {props.tabs.map((tab, index) => (
        <TabsContent key={tab.value} value={tab.value} className="flex flex-col gap-3">
          {panels[index] ?? null}
        </TabsContent>
      ))}
    </Tabs>
  );
}

export function UiSeparator(): ReactElement {
  return <Separator className="my-1" />;
}
