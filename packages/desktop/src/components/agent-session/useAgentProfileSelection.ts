import { useCallback, useMemo, useState } from "react";
import { useAgentProfiles, type AgentProfileOption } from "@/api/agentRuntime";
import type { ClaudeProfileSelection } from "./useClaudeProfileSelection";
import { trackFeature } from "@/lib/feature-usage";

const EMPTY_PROFILES: AgentProfileOption[] = [];

/** Provider-neutral profile selection. The returned legacy field names keep the
 * existing presentational components wire-compatible while they are renamed. */
export function useAgentProfileSelection({
  providerId,
  supportsProfiles,
  cwd,
  wsSessionId,
  sessionProfile,
  workspaceProfile,
  onSessionProfileChange,
  machine,
}: {
  providerId: string;
  supportsProfiles: boolean;
  cwd?: string;
  wsSessionId?: string;
  sessionProfile?: string;
  workspaceProfile?: string;
  onSessionProfileChange?: (profile: string) => void;
  /** The machine the conversation runs on, when it is another one: its profiles. */
  machine?: string;
}): ClaudeProfileSelection {
  const query = useAgentProfiles(supportsProfiles ? providerId : undefined, cwd, machine);
  const scope = `${machine ?? ""}:${wsSessionId ?? ""}:${providerId}`;
  const [draft, setDraft] = useState<{ scope: string; profile?: string }>({ scope });
  if (draft.scope !== scope) setDraft({ scope });
  const profiles = query.data?.profiles ?? EMPTY_PROFILES;
  const active =
    query.data?.active_profile ?? query.data?.default_profile ?? profiles[0]?.id ?? "default";
  const confirmed = listedProfile(profiles, sessionProfile);
  const chosen =
    !sessionProfile && draft.scope === scope ? listedProfile(profiles, draft.profile) : undefined;
  const selected = confirmed ?? chosen ?? workspaceProfile ?? active;
  // A queued first prompt must let session.init resolve its implicit default.
  // Forward a profile only when confirmed by the session or chosen explicitly.
  const ready = query.data != null && !query.isError;
  const promptProfile = ready ? (confirmed ?? chosen) : undefined;
  const catalogSelection = ready ? listedProfile(profiles, sessionProfile ?? selected) : undefined;
  const catalogProfile = catalogSelection !== active ? catalogSelection : undefined;
  const change = useCallback(
    (profile: string) => {
      trackFeature("provider_profile_switch");
      if (!sessionProfile) setDraft({ scope, profile });
      onSessionProfileChange?.(profile);
    },
    [onSessionProfileChange, scope, sessionProfile],
  );
  return useMemo(
    () => ({
      selectedClaudeProfile: selected,
      promptProfile,
      activeClaudeProfile: active,
      catalogProfile,
      claudeProfiles: profiles.map((profile) => ({
        name: profile.id,
        label: profile.label,
        env: {},
      })),
      claudeProfilesLoading: supportsProfiles && query.isLoading,
      claudeProfilesError: supportsProfiles && query.isError,
      handleClaudeProfileChange: change,
    }),
    [
      active,
      catalogProfile,
      change,
      profiles,
      promptProfile,
      query.isError,
      query.isLoading,
      selected,
      supportsProfiles,
    ],
  );
}

function listedProfile(profiles: AgentProfileOption[], id: string | undefined): string | undefined {
  return profiles.some((profile) => profile.id === id) ? id : undefined;
}
