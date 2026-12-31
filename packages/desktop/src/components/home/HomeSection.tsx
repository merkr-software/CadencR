import { createContext, useContext, useId, type ReactElement, type ReactNode } from "react";
import { ArrowUpRightIcon, EyeOffIcon } from "lucide-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorMessage } from "@/lib/api-errors";
import type { HomeSectionId } from "@/lib/home/home-sections";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import type { HomeConversation } from "./home-conversation";
import { HOME_SECTION_META } from "./home-section-meta";
import { HOME_INDENT_CLASS, HOME_ROW_CLASS, HOME_ROW_INDENT_CLASS } from "./home-row";
import type { HomeNavigation } from "./useHomeNavigation";

/** What every section of Home works from. */
export interface HomeSectionProps {
  conversation: HomeConversation;
  navigation: HomeNavigation;
}

const HideSectionContext = createContext<(id: HomeSectionId) => void>(() => {});
/** Lets each section take itself off the tab, from its context menu. */
export const HideSectionProvider = HideSectionContext.Provider;

/** What a block of Home holds: no frame of its own, a line parts it from the next. */
export const HOME_BLOCK_CLASS = "@container min-w-0 px-5 py-3.5 phone:px-4";

/**
 * The first line of a block: its icon on the rail, in its color, then its name
 * in full ink. Everything under it starts on one of these two edges.
 */
export function HomeHeading({
  icon,
  children,
  aside,
}: {
  icon: ReactNode;
  /** The name. It truncates itself: done here, that would clip its touch target. */
  children: ReactNode;
  /**
   * At the far end of the line, which it never makes taller; under the name,
   * on its edge, where the line has no room for both.
   */
  aside?: ReactNode;
}): ReactElement {
  return (
    // Every line starts on the text's edge; the first one steps back to the rail for the icon.
    <header
      className={cn(
        HOME_INDENT_CLASS,
        "flex min-h-6 min-w-0 flex-wrap items-center justify-between gap-2 pb-1 phone:pb-3",
      )}
    >
      <div className="-ml-6 flex max-w-[calc(100%+1.5rem)] min-w-0 items-center gap-2">
        <span aria-hidden className="grid size-4 shrink-0 place-items-center [&_svg]:size-4">
          {icon}
        </span>
        <div className="min-w-0 text-[13px] leading-5 font-semibold text-foreground">
          {children}
        </div>
      </div>
      {aside && <div className="-my-1 flex min-w-0 items-center">{aside}</div>}
    </header>
  );
}

/** One section of Home: its name, which opens the tab that has the whole story where there is one. */
export function HomeSection({
  id,
  tone,
  count,
  aside,
  openLabel,
  onOpen,
  children,
}: {
  id: HomeSectionId;
  /** The icon's color, where what it is about has one of its own. */
  tone?: string;
  /** How many there are, or how far they are, right after the name. */
  count?: ReactNode;
  aside?: ReactNode;
  /** What a click on the name does, in words. */
  openLabel?: string;
  onOpen?: () => void;
  children: ReactNode;
}): ReactElement {
  // `HOME_SECTION_META` reads translated getters: re-render on a language change.
  useUiTranslation();
  const titleId = useId();
  const { label, Icon, tone: ownTone } = HOME_SECTION_META[id];
  const name = (
    <span className="block min-w-0 truncate">
      <span id={titleId}>{label}</span>
      {count !== undefined && (
        <span className="ml-1.5 font-medium text-muted-foreground tabular-nums">{count}</span>
      )}
    </span>
  );
  return (
    <HomeSectionMenu id={id}>
      <section aria-labelledby={titleId} data-home-section={id} className={HOME_BLOCK_CLASS}>
        <HomeHeading icon={<Icon className={tone ?? ownTone} />} aside={aside}>
          <h3>
            {onOpen ? (
              <button
                type="button"
                title={openLabel}
                onClick={onOpen}
                className="group/open flex max-w-full items-center rounded-sm text-left outline-none focus-visible:ring-1 focus-visible:ring-ring phone:hit-area"
              >
                {name}
                <ArrowUpRightIcon
                  aria-hidden
                  className="ml-1 size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/open:opacity-100 group-focus-visible/open:opacity-100"
                />
              </button>
            ) : (
              name
            )}
          </h3>
        </HomeHeading>
        <div className="min-w-0 text-[12.5px] leading-5 text-foreground">{children}</div>
      </section>
    </HomeSectionMenu>
  );
}

function HomeSectionMenu({
  id,
  children,
}: {
  id: HomeSectionId;
  children: ReactElement;
}): ReactElement {
  const { t } = useUiTranslation();
  const hide = useContext(HideSectionContext);
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => hide(id)}>
          <EyeOffIcon />
          {t("workspace.home.hideSection", "Hide {{section}}", {
            section: HOME_SECTION_META[id].label,
          })}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** The last line of a list that keeps some of its rows folded. */
export function HomeMore({
  open,
  hidden,
  onToggle,
}: {
  open: boolean;
  /** How many rows it keeps out of sight while folded. */
  hidden: number;
  onToggle: () => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (hidden <= 0) return null;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        HOME_ROW_CLASS,
        HOME_ROW_INDENT_CLASS,
        "text-xs text-muted-foreground hover:text-foreground",
      )}
    >
      {open
        ? t("workspace.home.showLess", "Show less")
        : t("workspace.home.showMore", "Show {{count, number}} more", { count: hidden })}
    </button>
  );
}

/** What a section says of its rows before it has them: that they are read, or why they could not be. */
export function HomeReading({
  error,
  failure,
  loading,
  onRetry,
}: {
  error: unknown;
  /** What to say of an error without a message of its own. */
  failure: string;
  loading: boolean;
  onRetry: () => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (error) return <HomeError message={apiErrorMessage(error, failure)} onRetry={onRetry} />;
  if (!loading) return null;
  return (
    <div
      role="status"
      aria-label={t("common.loading", "Loading…")}
      className={cn(HOME_INDENT_CLASS, "py-2.5")}
    >
      <Skeleton className="h-3 w-2/5" />
    </div>
  );
}

/** What a section says when it could not read its facts, and a way to ask again. */
export function HomeError({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <p
      role="alert"
      className={cn(
        HOME_INDENT_CLASS,
        "flex flex-wrap items-baseline gap-x-2 py-1 text-xs leading-5 text-destructive",
      )}
    >
      <span className="max-w-full min-w-0 break-words">{message}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded-sm font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-1 focus-visible:ring-ring phone:hit-area"
        >
          {t("common.retry", "Retry")}
        </button>
      )}
    </p>
  );
}
