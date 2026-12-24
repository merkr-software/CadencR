import { describe, expect, it } from "vitest";
import { act, render, screen } from "@/test-utils";
import { CLIENT_TRANSCRIPT_ERRORS } from "@/lib/client-transcript-errors";
import { uiI18n } from "@/lib/i18n/ui";
import { ErrorBlock } from "./ErrorBlock";

describe("ErrorBlock", () => {
  it("shows a hidden tool's failure as is", () => {
    render(<ErrorBlock content="Runtime coordination failed" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Runtime coordination failed");
  });

  it("retranslates a mounted client error while preserving provider details", async () => {
    const { key, message } = CLIENT_TRANSCRIPT_ERRORS.MALFORMED_MESSAGE;
    const providerMessage = "Unexpected chunk from provider";
    render(
      <>
        <ErrorBlock blockId="ws-err-1" code="MALFORMED_MESSAGE" content={message} />
        <ErrorBlock blockId="provider-1" code="MALFORMED_MESSAGE" content={providerMessage} />
      </>,
    );
    expect(screen.getByText(message)).toBeVisible();

    uiI18n.addResourceBundle("fr", "ui", { [key]: "Mise à jour illisible." });
    try {
      await act(() => uiI18n.changeLanguage("fr"));
      expect(screen.getByText("Mise à jour illisible.")).toBeVisible();
      expect(screen.queryByText(message)).toBeNull();
      expect(screen.getByText(providerMessage)).toBeVisible();
    } finally {
      await act(() => uiI18n.changeLanguage("en"));
      uiI18n.removeResourceBundle("fr", "ui");
    }
  });

  it("leads with the provider's words and keeps the raw text one click away", async () => {
    const raw =
      "Claude Code ended the turn with an error (success): You've hit your 5-hour limit · resets 7pm [stop reason: stop_sequence]";
    const { user } = render(<ErrorBlock blockId="msg-9" code="SUCCESS" content={raw} />);
    expect(screen.getByText("You've hit your 5-hour limit · resets 7pm")).toBeVisible();
    expect(screen.queryByText(/ended the turn with an error/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText(/^SUCCESS Claude Code ended the turn with an error/)).toBeVisible();
    // Outside a live session there is no turn to continue: no recovery buttons.
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
  });

  it("offers no details when the row already says everything", () => {
    render(<ErrorBlock blockId="msg-12" content="Selected model is at capacity." />);
    expect(screen.getByRole("button", { name: "Copy error" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Details" })).not.toBeInTheDocument();
  });

  it.each([
    ["a plain error", <ErrorBlock key="plain" content="Something broke" />],
    [
      "a turn-ending error",
      <ErrorBlock
        key="turn"
        blockId="msg-11"
        code="ERROR_DURING_EXECUTION"
        content="Claude Code ended the turn with an error (error_during_execution): 529 overloaded"
      />,
    ],
  ])("holds season-mode snow on %s", (_name, block) => {
    render(block);
    expect(screen.getByRole("alert")).toHaveAttribute("data-season-surface", "error");
  });

  it("shows an unreadable setting's cause up front, without a turn to continue", () => {
    render(
      <ErrorBlock
        blockId="msg-10"
        code="SETTINGS_READ_FAILED"
        content="Cadencr could not read the settings file /p/qa.settings.json: Is a directory"
      />,
    );
    expect(
      screen.getByText("Cadencr couldn't read a setting this conversation needs"),
    ).toBeInTheDocument();
    expect(screen.getByText(/qa\.settings\.json: Is a directory/)).toBeInTheDocument();
    expect(screen.queryByText(/ended its turn/)).not.toBeInTheDocument();
  });
});
