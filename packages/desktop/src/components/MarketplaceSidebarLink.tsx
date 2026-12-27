import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, type ReactElement } from "react";
import { ArrowUp, Blocks } from "lucide-react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { useMarketplaceUpdateCount } from "@/hooks/useMarketplaceListings";
import { cn } from "@/lib/utils";

/**
 * Sidebar entry for the Marketplace, above Agents. When installed plugins have
 * a newer compatible version, a second button in the row counts them and opens
 * the Updates view directly.
 */
export const MarketplaceSidebarLink = memo(function MarketplaceSidebarLink(): ReactElement {
  const { t } = useUiTranslation();
  const active = useRouterState({
    select: (state) => state.location.pathname.startsWith("/marketplace"),
  });
  const updates = useMarketplaceUpdateCount();
  return (
    <div className="relative">
      <Link
        to="/marketplace"
        data-nav-item
        data-nav-type="marketplace"
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none transition-colors",
          "focus-visible:bg-accent focus-visible:outline-none",
          active
            ? "bg-accent/50 text-accent-foreground font-medium"
            : "text-foreground hover:bg-accent/50",
          updates > 0 && "pr-14",
        )}
      >
        <Blocks className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">
          {t("sidebar.marketplaceSidebarLink.marketplace", "Marketplace")}
        </span>
      </Link>
      {updates > 0 && <UpdatesButton count={updates} />}
    </div>
  );
});

/** A sibling of the row's link, never inside it: two controls, two targets. */
function UpdatesButton({ count }: { count: number }): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const label = t(
    "sidebar.marketplaceSidebarLink.showUpdates",
    "{{count}} updates available. Show updates",
    { count, defaultValue_one: "{{count}} update available. Show update" },
  );
  return (
    <Button
      variant="ghost"
      size="xs"
      // No nav type: the sidebar's Enter shortcut clicks it.
      data-nav-item
      title={label}
      aria-label={label}
      onClick={() => void navigate({ to: "/marketplace", search: { view: "updates" } })}
      className="absolute inset-y-0 right-1 my-auto bg-primary/10 font-mono text-[10px] text-primary tabular-nums hover:bg-primary/15 hover:text-primary"
    >
      <ArrowUp aria-hidden="true" />
      {count}
    </Button>
  );
}
