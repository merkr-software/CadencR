import { useUiTranslation, translateUi } from "@/lib/i18n/ui";
import {
  forwardRef,
  memo,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
  $createParagraphNode,
  $getRoot,
  $isElementNode,
  $isTextNode,
  $setSelection,
  type LexicalEditor,
} from "lexical";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import { MentionNode } from "./nodes/MentionNode";
import { MentionPlugin } from "./plugins/MentionPlugin";
import { SlashCommandNode } from "./nodes/SlashCommandNode";
import { SlashCommandPlugin } from "./plugins/SlashCommandPlugin";
import { KeyboardShortcutsPlugin } from "./plugins/KeyboardShortcutsPlugin";
import { ImagePastePlugin } from "./plugins/ImagePastePlugin";
import { LongPastePlugin } from "./plugins/LongPastePlugin";
import { ConversationReferencePlugin } from "./plugins/ConversationReferencePlugin";
import { ConversationReferenceBadgesPlugin } from "./plugins/ConversationReferenceBadgesPlugin";
import { ConversationReferenceNode } from "./nodes/ConversationReferenceNode";
import { $isShellCommandPrefixNode, ShellCommandPrefixNode } from "./nodes/ShellCommandPrefixNode";
import { ShellCommandPlugin, type ShellCommandEditorState } from "./plugins/ShellCommandPlugin";
import { MarkdownTextNode } from "./nodes/MarkdownTextNode";
import { PROMPT_LINE_REPLACEMENT, PromptLineNode } from "./nodes/PromptLineNode";
import { PromptChangePlugin } from "./plugins/PromptChangePlugin";
import { PromptFormatPlugin } from "./plugins/PromptFormatPlugin";
import { PromptLineBreakPlugin } from "./plugins/PromptLineBreakPlugin";
import { PromptSuggestionPlugin } from "./plugins/PromptSuggestionPlugin";
import { PromptReferencesPlugin } from "./plugins/PromptReferencesPlugin";
import { $writeEditorText, getEditorText, insertEditorText, setEditorText } from "./editor-utils";
import { promptEditorSyntax, type PromptEditorSyntax } from "./prompt-command-syntax";
import "./prompt-editor.css";
import type { SlashCommand } from "@/lib/slash-command";
import {
  DEFAULT_PROMPT_COMMAND_POLICY,
  promptCommandTriggers,
  type PromptCommandPolicy,
} from "@/lib/prompt-command-policy";

export interface PromptEditorHandle {
  focus: () => void;
  blur: () => void;
  clear: () => void;
  /** Set text. `moveSelection: false` populates without focusing the editor. */
  setText: (text: string, moveSelection?: boolean) => void;
  getText: () => string;
  /** Insert text at the caret (or at the end when the editor has no selection). */
  insertText: (text: string) => void;
  /** Exit shell mode while preserving the command text. */
  clearShellCommandMode: () => void;
}

interface PromptEditorProps {
  onChange?: (text: string) => void;
  placeholder?: string;
  className?: string;
  /** What the field holds, when it is not a message to the agent. */
  label?: string;
  /** `@` file mentions and `@@` conversation references (default true). */
  localReferences?: boolean;
  /** Project/feature scope for the `@` file-mention backend search. */
  mentionProjectId?: number;
  mentionFeatureId?: number;
  slashCommands?: SlashCommand[];
  slashCommandsLoading?: boolean;
  /** Why the provider's own commands could not be listed, shown in the `/` menu. */
  slashCommandsError?: string | null;
  /** The `/` and `$` menus (default true). */
  commandMenus?: boolean;
  promptCommandPolicy?: PromptCommandPolicy;
  /** Called when Enter pressed (no shift, no popover). Return true to consume. */
  onEnterSend?: () => boolean;
  /** Called on ⌘/Ctrl+Enter (queue while the agent works). Return true to consume. */
  onModEnterSend?: () => boolean;
  /** Called on ArrowUp at the document start for prompt history. */
  onArrowUp?: () => string | null;
  /** Called on ArrowDown at the document end for prompt history. */
  onArrowDown?: () => string | null;
  /** True while an untouched history entry is shown (see KeyboardShortcutsPlugin). */
  isBrowsingHistory?: () => boolean;
  disabled?: boolean;
  /** Initial text to populate the editor with (e.g. restored draft) */
  initialText?: string;
  /** Called when image files are pasted from the clipboard. */
  onPasteImages?: (files: File[]) => void;
  /** Called instead of inserting a very long text paste (see `LongPastePlugin`). */
  onPasteLongText?: (text: string) => void;
  /** Set while the placeholder is a suggested message: Tab then accepts it. */
  onAcceptSuggestion?: () => void;
  /** Id of what describes the prompt to a screen reader. */
  describedBy?: string;
}

function EditorRefPlugin({
  editorRef,
}: {
  editorRef: React.MutableRefObject<LexicalEditor | null>;
}) {
  const [editor] = useLexicalComposerContext();
  editorRef.current = editor;
  return null;
}

/**
 * A disabled editor must also refuse typing: `pointer-events-none` does not
 * stop a focused editor, and text typed during an awaited send is never saved
 * as a draft. Layout effect, so a refocus scheduled for the next frame lands
 * on an editable root again. Handles changes only; the mount value is in
 * `initialConfig`.
 */
function EditablePlugin({ editable }: { editable: boolean }) {
  const [editor] = useLexicalComposerContext();
  useLayoutEffect(() => editor.setEditable(editable), [editor, editable]);
  return null;
}

function removeShellCommandPrefix(): void {
  const root = $getRoot();
  const firstParagraph = root.getFirstChild();
  const firstNode = $isElementNode(firstParagraph) ? firstParagraph.getFirstChild() : null;
  if ($isShellCommandPrefixNode(firstNode)) {
    firstNode.remove();
  } else if ($isTextNode(firstNode) && firstNode.getTextContent().startsWith("!")) {
    firstNode.setTextContent(firstNode.getTextContent().slice(1));
  } else {
    return;
  }
  root.selectEnd();
}

function usePromptEditorHandle(
  ref: React.ForwardedRef<PromptEditorHandle>,
  editorRef: React.MutableRefObject<LexicalEditor | null>,
  syntax: PromptEditorSyntax,
): void {
  useImperativeHandle(ref, () => ({
    focus() {
      editorRef.current?.focus();
    },
    blur() {
      // Clear Lexical's selection so a pending update cannot refocus the editor.
      editorRef.current?.update(() => $setSelection(null));
      editorRef.current?.blur();
    },
    clear() {
      editorRef.current?.update(() => {
        const root = $getRoot();
        root.clear();
        root.append($createParagraphNode());
      });
    },
    setText(text: string, moveSelection = true) {
      if (editorRef.current) {
        setEditorText(editorRef.current, text, syntax, moveSelection);
      }
    },
    getText() {
      let text = "";
      editorRef.current?.getEditorState().read(() => {
        text = getEditorText();
      });
      return text;
    },
    insertText(text: string) {
      if (editorRef.current) insertEditorText(editorRef.current, text);
    },
    clearShellCommandMode() {
      editorRef.current?.update(removeShellCommandPrefix);
    },
  }));
}

function PromptPlaceholder({ children, shell }: { children: string; shell?: boolean }) {
  return (
    <div
      data-prompt-placeholder
      className={cn(
        "pointer-events-none absolute top-0 right-0 left-0 truncate text-sm leading-[22px] text-muted-foreground select-none phone:text-base pointer-coarse:text-base",
        shell && "font-mono",
      )}
    >
      {children}
    </div>
  );
}

function ShellPlaceholder() {
  const { t } = useUiTranslation();
  return (
    <PromptPlaceholder shell>
      {t("conversation.composer.promptEditor.typeAShellCommand", "Type a shell command…")}
    </PromptPlaceholder>
  );
}

function editableClassName(
  shell: ShellCommandEditorState,
  disabled: boolean | undefined,
  className: string | undefined,
): string {
  return cn(
    "w-full min-w-0 outline-none",
    shell.active && "font-mono",
    // Bare `!` stays a real (transparent) text node so Lexical keeps a caret
    // target, but pull it left by one character so the caret (and the hidden `!`)
    // rest at the line start beside the placeholder rather than one character in.
    shell.empty && "text-transparent caret-primary [&_[data-lexical-text]]:-ml-[1ch]",
    disabled && "pointer-events-none opacity-50",
    className,
  );
}

/** `@` file mentions and `@@` conversation references: what this machine holds. */
function LocalReferencePlugins({
  projectId,
  featureId,
}: {
  projectId: number | undefined;
  featureId: number | undefined;
}) {
  return (
    <>
      <MentionPlugin projectId={projectId} featureId={featureId} />
      <ConversationReferencePlugin currentFeatureId={featureId} />
    </>
  );
}

/** The `/` and `$` menus the provider's policy opens. */
function CommandMenuPlugins({
  commands,
  isLoading,
  error,
  policy,
}: {
  commands: SlashCommand[] | undefined;
  isLoading: boolean | undefined;
  error: string | null | undefined;
  policy: PromptCommandPolicy;
}) {
  return promptCommandTriggers(policy).map((trigger) => (
    <SlashCommandPlugin
      key={`${trigger.triggerChar}:${trigger.commandKindsAtPromptStart.join(",")}:${trigger.commandKindsMidPrompt.join(",")}`}
      commands={commands}
      isLoading={isLoading}
      error={error}
      commandKindsAtPromptStart={trigger.commandKindsAtPromptStart}
      commandKindsMidPrompt={trigger.commandKindsMidPrompt}
      triggerChar={trigger.triggerChar}
    />
  ));
}

const PromptEditorInner = forwardRef<PromptEditorHandle, PromptEditorProps>(
  function PromptEditorInner(
    {
      onChange,
      placeholder,
      className,
      label,
      localReferences = true,
      mentionProjectId,
      mentionFeatureId,
      slashCommands,
      slashCommandsLoading,
      slashCommandsError,
      commandMenus = true,
      promptCommandPolicy = DEFAULT_PROMPT_COMMAND_POLICY,
      onEnterSend,
      onModEnterSend,
      onArrowUp,
      onArrowDown,
      isBrowsingHistory,
      disabled,
      onPasteImages,
      onPasteLongText,
      onAcceptSuggestion,
      describedBy,
    },
    ref,
  ) {
    const { t } = useUiTranslation();
    const editorRef = useRef<LexicalEditor | null>(null);
    const [shellCommandState, setShellCommandState] = useState<ShellCommandEditorState>({
      active: false,
      empty: false,
    });
    const syntax = useMemo(
      () => promptEditorSyntax(slashCommands, promptCommandPolicy),
      [promptCommandPolicy, slashCommands],
    );
    usePromptEditorHandle(ref, editorRef, syntax);

    return (
      <>
        <EditorRefPlugin editorRef={editorRef} />
        <EditablePlugin editable={!disabled} />
        <PlainTextPlugin
          contentEditable={
            <ContentEditable
              className={editableClassName(shellCommandState, disabled, className)}
              // Shell commands are not prose. Suppress spellcheck in shell mode.
              spellCheck={!shellCommandState.active}
              aria-disabled={disabled}
              aria-describedby={describedBy}
              aria-label={
                label ??
                t("conversation.composer.promptEditor.messageToTheAgent", "Message to the agent")
              }
              aria-multiline
            />
          }
          placeholder={placeholder ? <PromptPlaceholder>{placeholder}</PromptPlaceholder> : null}
          ErrorBoundary={LexicalErrorBoundary}
        />
        {shellCommandState.empty && <ShellPlaceholder />}
        <HistoryPlugin />
        <ShellCommandPlugin
          enabled={promptCommandPolicy.userShell}
          onStateChange={setShellCommandState}
        />
        <PromptFormatPlugin syntax={syntax} />
        <PromptLineBreakPlugin />
        <PromptReferencesPlugin projectId={mentionProjectId} />
        <PromptChangePlugin onChange={onChange} />
        <ConversationReferenceBadgesPlugin />
        {!shellCommandState.active && (
          <>
            {localReferences ? (
              <LocalReferencePlugins projectId={mentionProjectId} featureId={mentionFeatureId} />
            ) : null}
            {commandMenus ? (
              <CommandMenuPlugins
                commands={slashCommands}
                isLoading={slashCommandsLoading}
                error={slashCommandsError}
                policy={promptCommandPolicy}
              />
            ) : null}
            <ImagePastePlugin onPasteImages={onPasteImages} />
            <LongPastePlugin onPasteLongText={onPasteLongText} />
          </>
        )}
        <PromptSuggestionPlugin onAccept={onAcceptSuggestion} />
        <KeyboardShortcutsPlugin
          onEnterSend={onEnterSend}
          onModEnterSend={onModEnterSend}
          onArrowUp={onArrowUp}
          onArrowDown={onArrowDown}
          isBrowsingHistory={isBrowsingHistory}
          syntax={syntax}
        />
      </>
    );
  },
);

const PromptEditorImpl = forwardRef<PromptEditorHandle, PromptEditorProps>(
  function PromptEditor(props, ref) {
    // `LexicalComposer` only reads `initialConfig` once on mount, but a fresh
    // object reference here would still re-create the closure (and the
    // `editorState` factory) on every parent render. Freezing it on mount
    // mirrors Lexical's semantics and keeps the composer's prop reference
    // stable. Note: changing `initialText` after mount is intentionally a
    // no-op — callers use `setText()` via the imperative handle to update the
    // editor at runtime (e.g. draft restore, history navigation).
    const initialPropsRef = useRef(props);
    // `LexicalComposer` sets editability on mount after its children's
    // effects, so the mount value has to come from the config.
    const initialConfig = useMemo(() => {
      const { initialText, disabled, slashCommands, promptCommandPolicy } = initialPropsRef.current;
      return {
        namespace: "PromptEditor",
        editable: !disabled,
        theme: { paragraph: "prompt-line m-0 leading-[22px]" },
        nodes: [
          PromptLineNode,
          PROMPT_LINE_REPLACEMENT,
          MarkdownTextNode,
          MentionNode,
          SlashCommandNode,
          ConversationReferenceNode,
          ShellCommandPrefixNode,
        ],
        onError(error: Error) {
          toast.error(
            translateUi(
              "conversation.composer.promptEditor.editorError",
              "Editor error: {{error}}",
              { error: error.message },
            ),
          );
        },
        editorState: initialText
          ? () =>
              $writeEditorText(
                initialText,
                promptEditorSyntax(
                  slashCommands,
                  promptCommandPolicy ?? DEFAULT_PROMPT_COMMAND_POLICY,
                ),
              )
          : undefined,
      };
    }, []);

    return (
      <LexicalComposer initialConfig={initialConfig}>
        {/* Keep sizing native. Measuring scrollHeight on each keystroke forced
            synchronous layout and cascaded through terminal and editor resize
            observers in split panes. The editable grows up to the CSS cap.
            This wrapper is the flex item of the prompt
            surface, so the height budget has to land here and be handed down.
            `self-stretch` takes the surface's height (which the surface caps
            and can shrink), `flex-col` + the editable's `flex-1 min-h-0` pass
            it to the editable, which scrolls. All used values, no percentage
            heights: those need a definite ancestor to resolve against, and
            WebKit resolves them differently from Blink inside a flex column.
            Keep the scroll on the editable, not here — `data-prompt-editor-anchor`
            lets slash menus fix-position to this box and escape composer overflow. */}
        <div
          className="relative flex min-h-0 min-w-0 flex-1 flex-col self-stretch"
          data-prompt-editor-anchor
        >
          <PromptEditorInner ref={ref} {...props} />
        </div>
      </LexicalComposer>
    );
  },
);

/** Memoized: it sits beside the agent stream, whose every delta re-renders its parents. */
export const PromptEditor = memo(PromptEditorImpl);
