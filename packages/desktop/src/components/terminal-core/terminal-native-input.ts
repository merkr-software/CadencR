import { translateUi } from "@/lib/i18n/ui";
import type { TerminalKey } from "@/lib/terminal-keys";

/** The renderer's hidden input: the element a real keystroke or paste targets. */
function requireTerminalInput(host: HTMLElement | null, notReadyMessage: string): HTMLElement {
  const input = host?.querySelector("textarea");
  if (!input) throw new Error(notReadyMessage);
  return input;
}

/** Keep clipboard actions on the renderer's native paste path, including its
 * bracketed-paste mode and sanitization. Writing to the socket bypasses both. */
export function pasteTerminalText(host: HTMLElement | null, text: string): void {
  if (!text) return;
  const input = requireTerminalInput(
    host,
    translateUi(
      "workspace.tools.terminalPaste.terminalIsNotReadyToPaste",
      "Terminal is not ready to paste",
    ),
  );
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  const event = new ClipboardEvent("paste", {
    clipboardData,
    bubbles: true,
    cancelable: true,
  });
  input.dispatchEvent(event);
}

/** Press a key through the renderer's own keyboard path, as a real keystroke
 * would: it encodes arrows for the active cursor mode, resets the scrollback
 * and goes through the Ctrl-arm transport. Writing raw bytes to the socket
 * skips all three. Like a typed key, nothing reaches the shell before the PTY
 * attaches. */
export function pressTerminalKey(host: HTMLElement | null, key: TerminalKey): void {
  const input = requireTerminalInput(
    host,
    translateUi(
      "workspace.tools.terminalNativeInput.terminalIsNotReadyForInput",
      "Terminal is not ready for input",
    ),
  );
  input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}
