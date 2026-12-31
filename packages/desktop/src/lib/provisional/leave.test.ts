import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelDiscard, discardWhenLeft, keepWhileShown, whileSending } from "./leave";

const mocks = vi.hoisted(() => ({ discard: vi.fn(), forget: vi.fn() }));
vi.mock("@/api/generated", () => ({ discardEmptyFeature: mocks.discard }));
vi.mock("@/components/project-feature-navigation", () => ({ forgetDeletedFeature: mocks.forget }));

const client = new QueryClient();

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.discard.mockResolvedValue({ discarded: true });
});
afterEach(() => vi.useRealTimers());

describe("leaving a new conversation with nothing in it", () => {
  it("asks the service to delete it, and forgets it once it did", async () => {
    discardWhenLeft(client, 5);
    await vi.runAllTimersAsync();
    expect(mocks.discard).toHaveBeenCalledExactlyOnceWith(5);
    expect(mocks.forget).toHaveBeenCalledWith(client, 5);
  });

  it("keeps what the service kept", async () => {
    mocks.discard.mockResolvedValue({ discarded: false });
    discardWhenLeft(client, 5);
    await vi.runAllTimersAsync();
    expect(mocks.forget).not.toHaveBeenCalled();
  });

  it("does nothing when the user came back to it", async () => {
    discardWhenLeft(client, 5);
    cancelDiscard(5);
    await vi.runAllTimersAsync();
    expect(mocks.discard).not.toHaveBeenCalled();
  });

  it("does nothing while its screen is still up, an error in place of its composer's start", async () => {
    const hide = keepWhileShown(5);
    discardWhenLeft(client, 5);
    await vi.runAllTimersAsync();
    expect(mocks.discard).not.toHaveBeenCalled();
    discardWhenLeft(client, 5);
    hide();
    await vi.runAllTimersAsync();
    expect(mocks.discard).toHaveBeenCalledOnce();
  });

  it("never asks once its first prompt left: the service may still be accepting it", async () => {
    let arrive = (): void => {};
    const sending = whileSending(6, () => new Promise<void>((resolve) => (arrive = resolve)));
    discardWhenLeft(client, 6);
    await vi.runAllTimersAsync();
    arrive();
    await sending;
    discardWhenLeft(client, 6);
    await vi.runAllTimersAsync();
    expect(mocks.discard).not.toHaveBeenCalled();
  });

  it("asks again after a prompt that could not leave", async () => {
    await expect(whileSending(7, () => Promise.reject(new Error("offline")))).rejects.toThrow();
    discardWhenLeft(client, 7);
    await vi.runAllTimersAsync();
    expect(mocks.discard).toHaveBeenCalledExactlyOnceWith(7);
  });
});
