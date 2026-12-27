import type { FacetValue } from "@/lib/agents-view/agents-finder";
import {
  NO_MISSION,
  ORIGINS,
  PR_STATUSES,
  type AgentFacts,
  type AgentOrigin,
  type FilterChip,
  type FilterKey,
  type PrStatus,
} from "@/lib/agents-view/agents-filter";
import { translateUi } from "@/lib/i18n/ui";
import { getProviderMetadata } from "@/lib/providers";
import { ATTENTION_LABEL, type AttentionState } from "@/lib/sidebar-attention";
import { STATUS_GROUP_ORDER } from "@/lib/sidebar-lens";

/** Other words for a value, in the user's language and in English. */
const STATE_KEYWORDS: Record<AttentionState, () => string> = {
  waiting: () =>
    translateUi("agents.view.finder.words.waiting", "waiting question permission approval"),
  failed: () => translateUi("agents.view.finder.words.failed", "failed error broken"),
  working: () => translateUi("agents.view.finder.words.working", "working running busy active"),
  unread: () => translateUi("agents.view.finder.words.unread", "unread finished done new"),
  idle: () => translateUi("agents.view.finder.words.idle", "idle read quiet inactive"),
};

const PR_LABEL: Record<PrStatus, () => string> = {
  failing: () => translateUi("agents.view.finder.pr.failing", "Failing pull request"),
  ready: () => translateUi("agents.view.finder.pr.ready", "Pull request ready to merge"),
  open: () => translateUi("agents.view.finder.pr.open", "Open pull request"),
  none: () => translateUi("agents.view.finder.pr.none", "No pull request"),
};

const ORIGIN_LABEL: Record<AgentOrigin, () => string> = {
  me: () => translateUi("agents.view.finder.origin.me", "Started by me"),
  agent: () => translateUi("agents.view.finder.origin.agent", "Started by an agent"),
};

const KEY_LABEL: Record<FilterKey, () => string> = {
  state: () => translateUi("agents.view.finder.key.state", "State"),
  mission: () => translateUi("agents.view.finder.key.mission", "Mission"),
  project: () => translateUi("agents.view.finder.key.project", "Project"),
  provider: () => translateUi("agents.view.finder.key.provider", "Agent"),
  label: () => translateUi("agents.view.finder.key.label", "Label"),
  pr: () => translateUi("agents.view.finder.key.pr", "Pull request"),
  origin: () => translateUi("agents.view.finder.key.origin", "Origin"),
  view: () => translateUi("agents.view.finder.key.view", "View"),
  text: () => translateUi("agents.view.finder.key.text", "Messages"),
};

export function filterKeyLabel(key: FilterKey): string {
  return KEY_LABEL[key]();
}

/** Everything the field can keep: fixed states, and the values agents have now. */
export function finderFacets(facts: readonly AgentFacts[]): readonly FacetValue[] {
  const states = STATUS_GROUP_ORDER.map((state) =>
    facet({ key: "state", value: state }, ATTENTION_LABEL[state], STATE_KEYWORDS[state]()),
  );
  const projects = new Map(facts.map((agent) => [agent.projectId, agent.projectName]));
  const missions = new Map(
    facts.flatMap(({ missionId, missionName }) => (missionName ? [[missionId, missionName]] : [])),
  );
  const providers = distinct(facts.map((agent) => agent.provider));
  const labels = distinct(facts.map((agent) => agent.label));
  return [
    ...states,
    ...[...projects].map(([id, name]) => facet({ key: "project", value: String(id) }, name)),
    ...providers.map((id) =>
      facet({ key: "provider", value: id }, getProviderMetadata(id)?.label ?? id, id),
    ),
    ...labels.map((label) => facet({ key: "label", value: label }, label)),
    ...PR_STATUSES.map((status) => facet({ key: "pr", value: status }, PR_LABEL[status](), "pr")),
    ...ORIGINS.map((origin) => facet({ key: "origin", value: origin }, ORIGIN_LABEL[origin]())),
    ...[...missions].map(([id, name]) => facet({ key: "mission", value: String(id) }, name)),
    facet({ key: "mission", value: NO_MISSION }, noMissionLabel()),
  ];
}

/** The agents that work alone, as a group. */
export function noMissionLabel(): string {
  return translateUi("agents.view.finder.noMission", "Outside missions");
}

function facet(chip: FilterChip, label: string, keywords = ""): FacetValue {
  return { chip, label, keywords };
}

function distinct(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((value) => value !== null))];
}

/** A chip's value as the user reads it. */
export function chipLabel(
  chip: FilterChip,
  facets: readonly FacetValue[],
  views: readonly { id: string; name: string }[],
): string {
  if (chip.key === "view") return views.find((view) => view.id === chip.value)?.name ?? chip.value;
  if (chip.key === "text") return chip.value;
  const known = facets.find(
    (candidate) => candidate.chip.key === chip.key && candidate.chip.value === chip.value,
  );
  return known?.label ?? chip.value;
}
