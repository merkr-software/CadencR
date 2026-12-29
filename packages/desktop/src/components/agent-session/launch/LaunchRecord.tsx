import { useCallback, useState, type ReactElement, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { suppressAutoScrollPin } from "@/lib/agent-scroll-suppression";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { LaunchPlace, LaunchSetup } from "@/lib/launch/launch-plan";
import { cn } from "@/lib/utils";
import { placeLabel, setupLabel, setupProgress } from "./launch-labels";
import {
  LaunchBranch,
  LaunchError,
  LaunchGraph,
  LaunchRetryButton,
  LaunchSetupTime,
} from "./LaunchGraph";
import { RECORD_PX } from "./launch-geometry";
import { LaunchOutput } from "./LaunchOutput";
import { LaunchNode } from "./LaunchRail";
import { LaunchSwap } from "./LaunchSwap";

interface LaunchRecordProps {
  place: LaunchPlace;
  trunk: string | null;
  /** What the setup command under way prints. */
  output: ReactNode;
  sessionId: string;
  featureId: number;
  onRetrySetup: () => void;
}

/**
 * What the line shortens, in order: the branch and the error, its first label,
 * then the setup's own (at 1). The rest keeps its width, so nothing runs over
 * the chevron or past the transcript's edge. Each rank outweighs the next by
 * enough that it loses less than a layout unit (1/64px) meanwhile: WebKit puts
 * an ellipsis on a text cut by one.
 */
const YIELDS_FIRST = "shrink-[10000000000]";
const YIELDS_SECOND = "shrink-[100000]";

/**
 * What the launch leaves once the agent speaks: one line, which follows the
 * setup commands to their end and unfolds into the graph and their output.
 */
export function LaunchRecord({
  place,
  trunk,
  output,
  sessionId,
  featureId,
  onRetrySetup,
}: LaunchRecordProps): ReactElement {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => {
    suppressAutoScrollPin();
    setOpen((value) => !value);
  }, []);
  const { t } = useUiTranslation();
  const { setup } = place;
  return (
    <div className="launch-record @container text-xs">
      <div className="flex min-w-0 items-center gap-2 @max-[40rem]:flex-wrap">
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          style={{ height: RECORD_PX }}
          className="launch-record-line -mx-1 flex min-w-0 items-center gap-2 rounded-sm px-1 text-left transition-colors hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none phone:hit-area"
        >
          <LaunchNode size="step" state="done" />
          <span
            className={cn(
              "launch-record-place-label ml-1 min-w-0 truncate font-medium text-muted-foreground",
              YIELDS_SECOND,
            )}
          >
            {placeLabel(place, t)}
          </span>
          {place.branch && (
            <LaunchBranch
              name={place.branch}
              className={cn(
                YIELDS_FIRST,
                // Hidden rather than cut to a letter or two.
                setup && (setup.state === "error" ? "@max-[40rem]:hidden" : "@max-[26rem]:hidden"),
              )}
            />
          )}
          {setup && <RecordedSetup setup={setup} />}
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "launch-record-rest size-3 shrink-0 text-muted-foreground/60 transition-transform duration-200 ease-[var(--ease-fluid)]",
              open && "rotate-90",
            )}
          />
        </button>
        {setup?.state === "error" && !open && <LaunchRetryButton onRetry={onRetrySetup} />}
      </div>
      <CollapsibleSection open={open}>
        <div className="pt-1">
          <LaunchGraph place={place} trunk={trunk} output={output} onRetrySetup={onRetrySetup} />
          {setup && <LaunchOutput sessionId={sessionId} featureId={featureId} />}
        </div>
      </CollapsibleSection>
    </div>
  );
}

/**
 * The setup, beside the agent or over. Its command under way is a tooltip: in
 * the line, each new one would move what follows it. Its parts are the line's
 * own items (`contents`): a box around them could shrink below what they need.
 */
function RecordedSetup({ setup }: { setup: LaunchSetup }): ReactElement {
  const { t } = useUiTranslation();
  const failed = setup.state === "error";
  const progress = setupProgress(setup, t);
  const command = setup.state === "active" ? setup.commands[setup.position - 1]?.text : undefined;
  return (
    <span title={command} className="launch-record-setup contents">
      <LaunchNode size="step" state={setup.state} style={{ marginLeft: 4 }} />
      <LaunchSwap
        text={setupLabel(setup.state, t)}
        className={cn(
          "ml-1 transition-colors duration-300",
          setup.state === "done" && "text-muted-foreground",
          failed && "font-medium text-[var(--acc-red)]",
        )}
      />
      {progress && <span className="shrink-0 text-muted-foreground tabular-nums">{progress}</span>}
      {setup.error && <LaunchError error={setup.error} className={YIELDS_FIRST} />}
      <LaunchSetupTime setup={setup} />
    </span>
  );
}
