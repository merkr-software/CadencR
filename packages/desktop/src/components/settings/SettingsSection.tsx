import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * One page of settings, on the settings screen or in the project settings: a
 * 20px title, the page's one-sentence purpose, then its `SettingsGroup`s,
 * generously spaced.
 *
 * The `id` is set as both an HTML id and a `data-section` attribute so deep
 * links can resolve it.
 */
export function SettingsSection({
  id,
  title,
  description,
  className,
  children,
}: {
  id?: string;
  title: ReactNode;
  /** The page's purpose. */
  description?: ReactNode;
  className?: string;
  children?: ReactNode;
}): React.JSX.Element {
  return (
    <section
      id={id}
      data-section={id ?? ""}
      aria-labelledby={id ? `${id}-title` : undefined}
      className={cn("scroll-mt-6", className)}
    >
      <header className="mb-8 space-y-1.5">
        <h2 id={id ? `${id}-title` : undefined} className="text-xl font-semibold tracking-tight">
          {title}
        </h2>
        {description ? (
          <p className="max-w-[68ch] text-[13px] leading-relaxed text-pretty text-muted-foreground">
            {description}
          </p>
        ) : null}
      </header>
      {/* One provider per page: hints inside open without the delay once one shows. */}
      <div className="space-y-9">
        <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
      </div>
    </section>
  );
}
