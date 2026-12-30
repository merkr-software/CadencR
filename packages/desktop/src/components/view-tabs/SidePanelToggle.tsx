import { PanelLeft, PanelLeftClose } from "lucide-react";
import type { ReactElement } from "react";

import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { Button } from "@/components/ui/button";
import { TOOL_BUTTON_CLASS } from "./tool-button";

/** Shows or hides the panel on the left of a view: first in the view's row. */
export function SidePanelToggle({
  open,
  label,
  tooltip = label,
  keys,
  disabled,
  unavailable = false,
  onToggle,
}: {
  open: boolean;
  label: string;
  tooltip?: string;
  keys: string[];
  disabled?: boolean;
  /** The view on screen has no such panel: nothing to show or hide. */
  unavailable?: boolean;
  onToggle: () => void;
}): ReactElement {
  // With no panel on screen, the "hide" glyph would name one that isn't there.
  const Icon = open && !unavailable ? PanelLeftClose : PanelLeft;
  return (
    <ShortcutTooltip
      label={tooltip}
      // The binding is gated with the button: don't offer a key that does nothing.
      keys={unavailable ? undefined : keys}
      alignLeft
      className="shrink-0 self-center"
    >
      <Button
        variant="ghost"
        size="icon"
        onClick={onToggle}
        disabled={disabled || unavailable}
        aria-pressed={unavailable ? undefined : open}
        aria-label={label}
        className={TOOL_BUTTON_CLASS}
      >
        <Icon className="size-3.5" aria-hidden />
      </Button>
    </ShortcutTooltip>
  );
}
