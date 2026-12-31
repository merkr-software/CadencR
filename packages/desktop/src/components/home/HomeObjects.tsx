import { Suspense, useMemo, type ReactElement } from "react";
import { LayoutDashboardIcon, MessageSquareIcon, SlidersHorizontalIcon } from "lucide-react";
import { ActivityTime } from "@/components/ActivityTime";
import { Button } from "@/components/ui/button";
import { INITIAL_HEIGHT } from "@/components/visuals/visual-frame-height";
import { HtmlVisual } from "@/components/visuals/visual-loaders";
import { VisualArtifactVersion } from "@/components/visuals/VisualArtifactVersion";
import { VisualLoading } from "@/components/visuals/VisualStatus";
import { useConversationObjects } from "@/hooks/useConversationObjects";
import {
  answerLines,
  homeObjects,
  homeObjectTitle,
  type HomeObject,
} from "@/lib/home/home-objects";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { useHomeDetail } from "@/stores/home-details-store";
import { HOME_INDENT_CLASS, HOME_META_CLASS, HOME_ROW_CLASS } from "./home-row";
import { HomeDisclosure } from "./HomeDisclosure";
import { HomeObjectStatusLabel } from "./HomeObjectStatusLabel";
import { HomeMore, HomeReading, HomeSection, type HomeSectionProps } from "./HomeSection";

/** Rows before the rest folds. */
const FOLDED_ROWS = 5;

/** What the agent drew: visuals to look at again, interactive UIs and what was answered. */
export function HomeObjects({ conversation, navigation }: HomeSectionProps): ReactElement {
  const { t } = useUiTranslation();
  const { featureId, state, active } = conversation;
  const query = useConversationObjects(featureId, state, active);
  const [all, toggleAll] = useHomeDetail(featureId, "all-objects");
  const objects = useMemo(() => (query.data ? homeObjects(query.data) : []), [query.data]);
  return (
    <HomeSection id="objects" count={query.data && objects.length}>
      <HomeReading
        error={query.error}
        failure={t("workspace.home.objects.loadFailed", "The objects could not be read")}
        loading={query.isLoading}
        onRetry={() => void query.refetch()}
      />
      <ul>
        {objects.slice(0, all ? objects.length : FOLDED_ROWS).map((entry) => (
          <ObjectRow
            key={entry.key}
            featureId={featureId}
            entry={entry}
            onShow={navigation.showMessage}
          />
        ))}
      </ul>
      <HomeMore open={all} hidden={objects.length - FOLDED_ROWS} onToggle={toggleAll} />
    </HomeSection>
  );
}

function ObjectRow({
  featureId,
  entry,
  onShow,
}: {
  featureId: number;
  entry: HomeObject;
  onShow: (messageId: number) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const [open, toggle] = useHomeDetail(featureId, `object:${entry.key}`);
  const { object, messageId, answer } = entry;
  const show = messageId === null ? undefined : () => onShow(messageId);
  const hasDetails = object.kind === "visual" || object.kind === "drawing" || answer !== null;
  const summary = <ObjectSummary entry={entry} />;
  if (!hasDetails) {
    return (
      <li>
        <button
          type="button"
          disabled={!show}
          onClick={show}
          title={show && t("workspace.home.agents.show", "Show in the conversation")}
          className={cn(HOME_ROW_CLASS, "disabled:hover:bg-transparent")}
        >
          {summary}
        </button>
      </li>
    );
  }
  return (
    <li>
      <HomeDisclosure open={open} onToggle={toggle} summary={summary}>
        <div className={cn(HOME_INDENT_CLASS, "flex flex-col gap-2 pt-1 pb-3")}>
          {answer ? <Answer entry={answer} /> : <Preview entry={entry} />}
          {show && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="-ml-2 self-start text-muted-foreground phone:h-11"
              onClick={show}
            >
              <MessageSquareIcon />
              {t("workspace.home.agents.show", "Show in the conversation")}
            </Button>
          )}
        </div>
      </HomeDisclosure>
    </li>
  );
}

function ObjectSummary({ entry }: { entry: HomeObject }): ReactElement {
  const { t } = useUiTranslation();
  const { object, status } = entry;
  const isVisual = object.kind === "visual" || object.kind === "drawing";
  const title = useMemo(() => homeObjectTitle(object), [object]);
  const kind = isVisual
    ? t("conversation.stream.visual.visual", "Visual")
    : t("conversation.stream.visual.interactiveUi", "Interactive UI");
  const Icon = isVisual ? LayoutDashboardIcon : SlidersHorizontalIcon;
  return (
    <>
      <Icon
        aria-label={kind}
        className={cn(
          "size-4 shrink-0",
          isVisual ? "text-[var(--acc-pink)]" : "text-[var(--acc-purple)]",
        )}
      />
      <span className="min-w-0 truncate">{title ?? kind}</span>
      {object.kind === "visual" && object.version > 1 && (
        <span className={cn("shrink-0", HOME_META_CLASS)}>
          {t("conversation.stream.visualArtifact.version", "v{{version}}", {
            version: object.version,
          })}
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-2 pl-1">
        {status && <HomeObjectStatusLabel status={status} />}
        <ActivityTime
          iso={object.kind === "visual" ? object.updated_at : object.created_at}
          className={HOME_META_CLASS}
        />
      </span>
    </>
  );
}

function Preview({ entry: { object, key } }: { entry: HomeObject }): ReactElement | null {
  const { t } = useUiTranslation();
  if (object.kind === "visual")
    return <VisualArtifactVersion visualId={object.visual_id} version={object.version} />;
  if (object.kind !== "drawing") return null;
  return (
    <Suspense
      fallback={
        <VisualLoading
          label={t("conversation.stream.visual.loadingHtml", "Loading visual…")}
          height={INITIAL_HEIGHT}
        />
      }
    >
      <HtmlVisual code={object.source} heightAlias={`home:${key}`} />
    </Suspense>
  );
}

function Answer({ entry }: { entry: NonNullable<HomeObject["answer"]> }): ReactElement {
  const { t } = useUiTranslation();
  const lines = answerLines(entry);
  if (lines.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {t("workspace.home.objects.answerInConversation", "The conversation has the full answer.")}
      </p>
    );
  }
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs leading-4">
      {lines.map(({ name, value }) => (
        <div key={name} className="contents">
          <dt className="font-mono text-[11px] text-muted-foreground">{name}</dt>
          <dd className="line-clamp-3 break-words text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
