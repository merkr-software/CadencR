import type { TerminalKey } from "@/lib/terminal-keys";
import type { XTermPalette } from "@/lib/themes";

export interface TerminalCoreInstanceProps {
  featureId: number;
  projectId: number;
  existingPtyId?: string;
  requestedCwd?: string;
  theme?: XTermPalette;
  fontFamily?: string;
  onExit?: (ptyId: string) => void;
  onPtyReady?: (ptyId: string, cwd: string | null) => void;
  killOnUnmount?: boolean;
  initialCommand?: string;
  onInitialCommandConsumed?: () => void;
  initialNotice?: string;
  onInitialNoticeConsumed?: () => void;
  onTerminalFocus?: () => void;
  ctrlArmed?: boolean;
  onConsumeCtrl?: () => void;
}

export interface TerminalCoreInstanceHandle {
  focus: () => void;
  clearScreen: () => void;
  clearInput: () => void;
  blur: () => void;
  markForKill: () => void;
  /** Press a key a soft keyboard lacks through the renderer's native input,
   *  exactly as if typed. Throws while the renderer is not mounted. */
  pressKey: (key: TerminalKey) => void;
  /** The current selection, celeritty's own text-mode buffer copy — there is
   *  no DOM selection to read (the terminal draws to a WebGPU canvas). */
  getSelection: () => string | null;
  /** Paste through the renderer's native input, preserving bracketed-paste handling. */
  paste: (text: string) => void;
}
