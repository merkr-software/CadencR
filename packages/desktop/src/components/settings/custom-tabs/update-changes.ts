import type {
  PluginTabBackendBinary,
  PluginTabPendingUpdate,
  PluginTabSecretOrigin,
  PluginTabSummary,
  TabCommand,
} from "@/api/generated";

/**
 * What is marked "new" in a list of accesses: what a staged update asks for and
 * the installed version does not, or what a plugin's part asks for and its
 * plugin is not allowed yet.
 */
export interface AddedAccess {
  permissions: ReadonlySet<string>;
  origins: ReadonlySet<string>;
  /** Settings that name a site the user chooses. */
  userOrigins: ReadonlySet<string>;
  /** Secrets that go somewhere else than before (`secretOriginKey`). */
  secrets: ReadonlySet<string>;
  /** Programs it did not run, or not with such arguments, or not in the background. */
  commands: ReadonlySet<string>;
  /** The update ships a native program; the installed version runs none. */
  backend: boolean;
}

/** How the update changes the native program Cadencr would start. */
export type NativeProgramChange =
  | { kind: "added"; to: PluginTabBackendBinary | null }
  | { kind: "removed" }
  | {
      kind: "changed";
      /** `null` when the installed binary's facts are unknown. */
      from: PluginTabBackendBinary | null;
      to: PluginTabBackendBinary;
    };

type Installed = Pick<
  PluginTabSummary,
  "permissions" | "network" | "commands" | "backend" | "backend_binary"
>;

function addedTo(current: readonly string[], next: readonly string[]): ReadonlySet<string> {
  const known = new Set(current);
  return new Set(next.filter((item) => !known.has(item)));
}

/** A secret and where it may go: another place is another entry. */
export function secretOriginKey({ label, origin, setting }: PluginTabSecretOrigin): string {
  return JSON.stringify([label, origin ?? null, setting ?? null]);
}

/** Whether `next` accepts arguments, or a lifetime, that `current` does not. */
function commandWidened(current: TabCommand, next: TabCommand): boolean {
  if (next.long_running && !current.long_running) return true;
  const known = current.allowed_args;
  if (!known) return false;
  if (!next.allowed_args) return true;
  return next.allowed_args.some(
    (words) => !known.some((prefix) => prefix.every((word, index) => word === words[index])),
  );
}

export function addedAccess(tab: Installed, update: PluginTabPendingUpdate): AddedAccess {
  return {
    permissions: addedTo(tab.permissions, update.permissions),
    origins: addedTo(tab.network.allowed_origins, update.network.allowed_origins),
    userOrigins: addedTo(tab.network.user_origins, update.network.user_origins),
    secrets: addedTo(
      tab.network.secret_origins.map(secretOriginKey),
      update.network.secret_origins.map(secretOriginKey),
    ),
    commands: new Set(
      update.commands
        .filter((next) => {
          const current = tab.commands.find((command) => command.program === next.program);
          return !current || commandWidened(current, next);
        })
        .map((command) => command.program),
    ),
    backend: !tab.backend && !!update.backend,
  };
}

/** What the tab's plugin is not allowed yet; `null` when it was never allowed anything. */
export function newToPlugin({ new_access: access }: PluginTabSummary): AddedAccess | null {
  if (!access) return null;
  return {
    permissions: new Set(access.permissions),
    origins: new Set(access.allowed_origins),
    userOrigins: new Set(access.user_origins),
    secrets: new Set(access.secret_origins.map(secretOriginKey)),
    commands: new Set(access.commands),
    backend: access.backend,
  };
}

export function hasAdditions(added: AddedAccess): boolean {
  const { permissions, origins, userOrigins, secrets, commands } = added;
  return (
    added.backend ||
    [permissions, origins, userOrigins, secrets, commands].some((set) => set.size > 0)
  );
}

/** `null` when the update runs the very same program (or none, like the installed one). */
export function nativeProgramChange(
  tab: Installed,
  update: PluginTabPendingUpdate,
): NativeProgramChange | null {
  if (!update.backend) return tab.backend ? { kind: "removed" } : null;
  const to = update.backend_binary ?? null;
  if (!tab.backend) return { kind: "added", to };
  // Without the staged binary's facts nothing can be compared: say nothing rather than guess.
  if (!to) return null;
  const from = tab.backend_binary ?? null;
  if (from?.executable_sha256 === to.executable_sha256 && from.protocol === to.protocol)
    return null;
  return { kind: "changed", from, to };
}

/** The first 12 hex digits: enough to tell two builds apart at a glance. */
export function shortDigest(sha256: string): string {
  return sha256.slice(0, 12);
}
