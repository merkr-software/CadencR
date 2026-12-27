import { beforeEach, expect, it } from "vitest";

import { act, fireEvent, render, screen } from "@/test-utils";
import { requestConfirmation, usePluginTabRuntimeStore } from "@/lib/plugin-tabs/runtime-store";
import { PluginConfirmationDialog } from "./PluginConfirmationDialog";

const FROM = { instanceId: "page:github", plugin: { name: "GitHub" } };
const MERGE = {
  kind: "merge",
  repository: "https://github.com/acme/shop",
  number: 12,
  action: "merge",
  method: "squash",
  deletesBranch: true,
} as const;

beforeEach(() => usePluginTabRuntimeStore.setState({ confirmations: [] }));

it("says what is merged, where and how, and answers yes", async () => {
  render(<PluginConfirmationDialog instanceId="page:github" />);
  let answer!: Promise<boolean>;
  act(() => void (answer = requestConfirmation(FROM, MERGE)));
  expect(screen.getByRole("heading", { name: "Merge #12" })).toBeInTheDocument();
  expect(screen.getByText("github.com/acme/shop")).toBeInTheDocument();
  expect(screen.getByText("Squash and merge")).toBeInTheDocument();
  expect(screen.getByText("Its branch is deleted afterwards")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Merge" }));
  await expect(answer).resolves.toBe(true);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("answers no when it is closed, and shows only what its view asked", async () => {
  render(<PluginConfirmationDialog instanceId="page:github" />);
  act(() => void requestConfirmation({ ...FROM, instanceId: "7:plugin:graph" }, MERGE));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  let answer!: Promise<boolean>;
  act(() => void (answer = requestConfirmation(FROM, { kind: "open", url: "https://a.b/c" })));
  expect(screen.getByText("https://a.b/c")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await expect(answer).resolves.toBe(false);
});

it("is not confirmed by the chord the user sends a prompt with", async () => {
  render(<PluginConfirmationDialog instanceId="page:github" />);
  let answer!: Promise<boolean>;
  act(() => void (answer = requestConfirmation(FROM, MERGE)));
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Enter", metaKey: true });
  const merge = screen.getByRole("button", { name: "Merge" });
  expect(merge.querySelector("[data-kbd-hint]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await expect(answer).resolves.toBe(false);
});
