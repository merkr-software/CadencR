import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type RefObject,
} from "react";

import type { PrCreationPlan } from "@/api/generated";
import { shouldFocusPromptFromSurfaceClick } from "@/components/agent-prompt-focus";
import { RunningSweep } from "@/components/composer/RunningSweep";
import { PromptEditor, type PromptEditorHandle } from "@/components/prompt-editor/PromptEditor";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useUiTranslation } from "@/lib/i18n/ui";
import { editPullRequestDraft } from "@/stores/pull-request-draft-store";
import { DraftingStrip } from "./DraftingStrip";
import type { PullRequestForm } from "./usePullRequestForm";
import "./pull-request-composer.css";

interface PullRequestComposerProps {
  form: PullRequestForm;
  plan: PrCreationPlan;
}

/** What the AI is doing to a field: `undefined` once the user typed in it. */
type FieldDrafting = "writing" | "written" | undefined;

/**
 * The pull request's text, in the conversation's composer card: the same editor
 * and the same drawn markdown, without its `@`, `/` and `!` menus, which would
 * insert things only an agent understands.
 */
export function PullRequestComposer({ form, plan }: PullRequestComposerProps): ReactElement {
  const { draft } = form;
  const status = form.drafting?.status;
  const editorRef = useRef<PromptEditorHandle>(null);
  const focusDescription = useCallback((): void => editorRef.current?.focus(), []);
  const running = status === "running";
  // A text that was already there when the form opened does not arrive again.
  const [sawWriting, setSawWriting] = useState(running);
  if (running && !sawWriting) setSawWriting(true);
  const drafting: FieldDrafting = running
    ? "writing"
    : sawWriting && status === "done"
      ? "written"
      : undefined;
  return (
    <div
      data-composer-card
      className="glass-surface relative flex flex-col rounded-lg border border-transparent bg-muted/40 transition-colors focus-within:bg-muted/55"
    >
      {running && <RunningSweep />}
      <DraftingStrip form={form} />
      <TitleField
        form={form}
        drafting={draft.title === null ? drafting : undefined}
        onEnter={focusDescription}
      />
      <DescriptionField
        ref={editorRef}
        form={form}
        drafting={draft.body === null ? drafting : undefined}
      />
      <ComposerOptions form={form} templatePath={plan.template_path ?? null} />
    </div>
  );
}

function TitleField({
  form,
  drafting,
  onEnter,
}: {
  form: PullRequestForm;
  drafting: FieldDrafting;
  onEnter: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const phone = useIsMobile();
  const label = t("workspace.git.createPullRequest.title", "Title");
  // One line for the host, however many the card needs to show it.
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!event.metaKey && !event.ctrlKey) onEnter();
  };
  return (
    <div className="drafting-field px-4 pt-3 pb-2.5" data-drafting={drafting}>
      <Textarea
        // Never on a phone, where it would raise the keyboard over the form.
        autoFocus={!phone}
        rows={1}
        aria-label={label}
        placeholder={label}
        value={form.title}
        disabled={form.draft.submitting}
        onKeyDown={handleKeyDown}
        onChange={(event) =>
          editPullRequestDraft(form.draftKey, {
            title: event.target.value.replace(/\s*[\r\n]+\s*/g, " "),
          })
        }
        className="block field-sizing-content max-h-28 min-h-0 resize-none rounded-none border-0 p-0 text-[15px] leading-[22px] font-semibold shadow-none focus-visible:ring-0 md:text-[15px] phone:text-base pointer-coarse:text-base"
      />
    </div>
  );
}

function DescriptionField({
  ref,
  form,
  drafting,
}: {
  ref: RefObject<PromptEditorHandle | null>;
  form: PullRequestForm;
  drafting: FieldDrafting;
}): ReactElement {
  const { t } = useUiTranslation();
  const { body, draftKey } = form;
  // The editor keeps its own text: only one that came from elsewhere is written
  // into it, and only one that differs was typed. The first one too: given as
  // `initialText` it would come with a caret, and take the focus from the title.
  const shownRef = useRef("");
  useLayoutEffect(() => {
    if (shownRef.current === body) return;
    shownRef.current = body;
    ref.current?.setText(body, false);
  }, [body, ref]);
  const handleChange = useCallback(
    (text: string): void => {
      if (text === shownRef.current) return;
      shownRef.current = text;
      editPullRequestDraft(draftKey, { body: text });
    },
    [draftKey],
  );
  const handleSurfaceClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (shouldFocusPromptFromSurfaceClick(event.target)) ref.current?.focus();
  };
  return (
    <div
      className="drafting-field flex min-h-0 flex-col border-t border-border/60 px-4 pt-3 pb-2"
      data-drafting={drafting}
      onClick={handleSurfaceClick}
    >
      <PromptEditor
        ref={ref}
        onChange={handleChange}
        label={t("workspace.git.createPullRequest.description", "Description")}
        placeholder={t(
          "workspace.git.createPullRequest.describeChanges",
          "Describe the changes, in Markdown",
        )}
        localReferences={false}
        commandMenus={false}
        disabled={form.draft.submitting}
        // One height whatever the text, so an answer never moves the dialog.
        className="h-[min(38dvh,24rem)] min-h-44 phone:h-[30dvh] overflow-y-auto text-sm leading-[22px] phone:text-base pointer-coarse:text-base"
      />
    </div>
  );
}

/** The card's bottom row, where the conversation's composer has its instruments. */
function ComposerOptions({
  form,
  templatePath,
}: {
  form: PullRequestForm;
  templatePath: string | null;
}): ReactElement {
  const { t } = useUiTranslation();
  const { draft, draftKey } = form;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border/60 px-4 py-2.5">
      <label className="flex w-fit items-center gap-2 text-sm phone:min-h-11">
        <Checkbox
          checked={draft.draft}
          disabled={draft.submitting}
          onCheckedChange={(checked) => editPullRequestDraft(draftKey, { draft: checked === true })}
        />
        {t("workspace.git.createPullRequest.asDraft", "Create as a draft")}
      </label>
      {templatePath && (
        <p className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
          {t(
            "workspace.git.createPullRequest.fromTemplate",
            "Follows the repository's template, {{path}}.",
            { path: templatePath },
          )}
        </p>
      )}
    </div>
  );
}
