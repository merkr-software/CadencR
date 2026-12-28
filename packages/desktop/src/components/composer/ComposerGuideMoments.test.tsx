import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { COUNCIL_COMMAND } from "@/lib/guides/catalog/start-guides";
import type { SlashCommand } from "@/lib/slash-command";
import { useGuideStore } from "@/stores/guide-store";
import {
  createWorkspaceActivity,
  WorkspaceActivityProvider,
} from "../workspace-pool/workspace-activity";
import { ComposerGuideMoments } from "./ComposerGuideMoments";

const skills = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/mcp-settings", () => ({ useCadencrSkillsEnabled: () => skills.enabled }));

const COUNCIL: SlashCommand[] = [{ name: COUNCIL_COMMAND, description: "", kind: "cadencr" }];
const moments = () => useGuideStore.getState().moments;

function composer({
  isFirstPrompt = false,
  isRunning = false,
  canSteer = true,
  hasFullSyntax = true,
  commands = COUNCIL,
  active = true,
  inPane = false,
} = {}) {
  return (
    <WorkspaceActivityProvider value={createWorkspaceActivity(active)}>
      <div {...(inPane && { "data-agent-pane": 1 })}>
        <ComposerGuideMoments
          isFirstPrompt={isFirstPrompt}
          isRunning={isRunning}
          canSteer={canSteer}
          hasFullSyntax={hasFullSyntax}
          commands={commands}
        />
      </div>
    </WorkspaceActivityProvider>
  );
}

beforeEach(() => {
  skills.enabled = true;
  useGuideStore.setState({ playing: null, moments: [] });
});

describe("ComposerGuideMoments", () => {
  it.each([
    ["before the first message", { isFirstPrompt: true }, ["council", "mode-model"]],
    ["without the council skill", { isFirstPrompt: true, commands: [] }, ["mode-model"]],
    ["while the agent works", { isRunning: true }, ["steer"]],
    ["while messages wait in the queue", { isRunning: true, canSteer: false }, []],
    ["once it has answered", {}, ["prompt-syntax", "tabs"]],
    ["where the symbols do less", { hasFullSyntax: false }, ["tabs"]],
    ["in a hidden workspace", { active: false }, []],
    ["in a pane of the Agents page", { inPane: true }, []],
  ])("says what is on screen %s", (_name, props, expected) => {
    render(composer(props));
    expect(moments().toSorted()).toEqual(expected);
  });

  it("keeps the council for when Cadencr's skills can run", () => {
    skills.enabled = false;
    render(composer({ isFirstPrompt: true }));
    expect(moments()).toEqual(["mode-model"]);
  });
});
