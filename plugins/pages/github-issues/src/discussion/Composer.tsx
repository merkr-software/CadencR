import { useId, useState, type ReactElement, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { Button, Textarea, cn } from "@cadencr/tab-kit";

import { Body } from "./Body";

export interface ComposerProps {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  send: string;
  sending?: string;
  busy: boolean;
  onSend: () => void;
  onCancel?: () => void;
  /** Other actions, before the main one. */
  actions?: ReactNode;
  autoFocus?: boolean;
  /** Smaller, for an answer in a thread. */
  compact?: boolean;
}

/** Where a comment is written, in Markdown. ⌘ or Ctrl with Enter sends it. */
export function Composer(props: ComposerProps): ReactElement {
  const { value, busy, onSend, onCancel, compact } = props;
  const [preview, setPreview] = useState(false);
  const id = useId();
  const empty = value.trim() === "";
  return (
    <div
      tabIndex={-1}
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-input outline-none bg-background p-2",
        "transition-colors duration-150 focus-within:border-ring",
      )}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !empty && !busy) {
          event.preventDefault();
          onSend();
        }
        if (event.key === "Escape" && event.target instanceof HTMLTextAreaElement) {
          event.stopPropagation();
          event.preventDefault();
          // Escape never throws words away: that is what Cancel is for.
          if (empty && onCancel) onCancel();
          else event.currentTarget.focus();
        }
      }}
    >
      <label htmlFor={id} className="sr-only">
        {props.label}
      </label>
      {preview ? (
        <div className={cn("px-2 py-1.5", compact ? "min-h-14" : "min-h-24")}>
          <Body text={value} className="text-[13px]" />
        </div>
      ) : (
        <Textarea
          id={id}
          value={value}
          placeholder={props.placeholder}
          autoFocus={props.autoFocus}
          disabled={busy}
          onChange={(event) => props.onChange(event.target.value)}
          className={cn(
            "field-sizing-content max-h-96 resize-none border-0 bg-transparent px-2 py-1.5 leading-relaxed shadow-none focus-visible:ring-0 md:text-[13px]",
            compact ? "min-h-14" : "min-h-24",
          )}
        />
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!empty && (
          <Button
            size="xs"
            variant="ghost"
            className="mr-auto text-muted-foreground"
            aria-pressed={preview}
            onClick={() => setPreview(!preview)}
          >
            {preview ? "Keep writing" : "Preview"}
          </Button>
        )}
        {onCancel && (
          <Button size="xs" variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
        {props.actions}
        <Button size="xs" disabled={empty || busy} onClick={onSend}>
          {busy && <LoaderCircle aria-hidden className="motion-safe:animate-spin" />}
          {busy ? (props.sending ?? "Sending…") : props.send}
        </Button>
      </div>
    </div>
  );
}
