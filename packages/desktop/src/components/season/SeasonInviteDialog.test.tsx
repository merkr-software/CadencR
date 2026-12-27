import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@/test-utils";
import { TEST_SEASON_EVENT } from "@/test-fixtures/season-event";
import { SeasonInviteDialog } from "./SeasonInviteDialog";

const state = vi.hoisted(() => ({
  enabled: false,
  isFetched: true,
  isSaving: false,
  setEnabled: vi.fn(),
  suggestedLanguage: undefined as string | undefined,
  markSeasonOffered: vi.fn(),
}));

vi.mock("@/lib/season/season-setting", () => ({
  useSeasonMode: () => ({
    enabled: state.enabled,
    setEnabled: state.setEnabled,
    toggle: vi.fn(),
    isLoading: !state.isFetched,
    isFetched: state.isFetched,
    isSaving: state.isSaving,
  }),
}));

vi.mock("@/lib/i18n/LanguageProvider", () => ({
  useLanguageSettingState: () => ({ suggestedLanguage: state.suggestedLanguage }),
}));

vi.mock("@/lib/season/season-invite", () => ({
  markSeasonOffered: state.markSeasonOffered,
}));

const TITLE = "Some leaves in Cadencr?";
const TURN_ON = "Turn on season mode";

const OFFER = { event: TEST_SEASON_EVENT, occurrence: "harvest-2027" };

function renderInvite() {
  const onDone = vi.fn();
  const view = render(<SeasonInviteDialog offer={OFFER} onDone={onDone} />);
  const rerender = (): void => view.rerender(<SeasonInviteDialog offer={OFFER} onDone={onDone} />);
  return { onDone, rerender };
}

beforeEach(() => {
  Object.assign(state, {
    enabled: false,
    isFetched: true,
    isSaving: false,
    suggestedLanguage: undefined,
  });
  state.setEnabled.mockClear();
  state.markSeasonOffered.mockClear();
});

describe("SeasonInviteDialog", () => {
  it("offers the mode and remembers the event it did", () => {
    const { onDone } = renderInvite();
    expect(screen.getByRole("dialog", { name: TITLE })).toBeInTheDocument();
    expect(state.markSeasonOffered).toHaveBeenCalledWith("harvest-2027");
    expect(onDone).not.toHaveBeenCalled();
  });

  it("steps aside, without remembering anything, when the mode is already on", () => {
    state.enabled = true;
    const { onDone } = renderInvite();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(state.markSeasonOffered).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("waits for the setting's first read and the language suggestion before opening", () => {
    state.isFetched = false;
    state.suggestedLanguage = "fr-FR";
    const { rerender } = renderInvite();
    expect(screen.queryByRole("dialog")).toBeNull();

    state.isFetched = true;
    rerender();
    expect(screen.queryByRole("dialog")).toBeNull();

    state.suggestedLanguage = undefined;
    rerender();
    expect(screen.getByRole("dialog", { name: TITLE })).toBeInTheDocument();
  });

  it("turns the mode on and closes only once the backend confirms", () => {
    const { onDone, rerender } = renderInvite();
    act(() => screen.getByRole("button", { name: TURN_ON }).click());
    expect(state.setEnabled).toHaveBeenCalledWith(true);
    expect(screen.getByRole("dialog", { name: TITLE })).toBeInTheDocument();

    state.isSaving = true;
    rerender();
    expect(screen.getByRole("button", { name: "Not now" })).toBeDisabled();
    expect(onDone).not.toHaveBeenCalled();

    state.isSaving = false;
    state.enabled = true;
    rerender();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("stays open with its buttons back when the write fails, so it can be retried", () => {
    const { onDone, rerender } = renderInvite();
    act(() => screen.getByRole("button", { name: TURN_ON }).click());
    state.isSaving = true;
    rerender();
    expect(screen.getByRole("button", { name: TURN_ON })).toBeDisabled();

    // The write ends without the setting turning on (`useSetting` toasts why).
    state.isSaving = false;
    rerender();
    expect(screen.getByRole("dialog", { name: TITLE })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: TURN_ON })).toBeEnabled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("closes on Not now without touching the setting", () => {
    const { onDone } = renderInvite();
    act(() => screen.getByRole("button", { name: "Not now" }).click());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(state.setEnabled).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
