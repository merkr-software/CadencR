import { BarChart3, Cpu, HardDrive, Info, Server, Signpost } from "lucide-react";
import { SETTINGS_ANCHORS as A } from "./settings-anchor-ids";
import {
  settingsIcon,
  settingsKeywords,
  settingsLabel,
  type SettingsNavGroup,
  type SettingsPageMeta,
  type SettingsTranslator,
} from "./settings-catalog-types";

export function systemSettings(t: SettingsTranslator): SettingsNavGroup {
  return {
    ...settingsLabel(t, "settings.nav.groups.system", "System"),
    pages: [
      machinesPage(t),
      statsPage(t),
      processesPage(t),
      storagePage(t),
      guidesPage(t),
      aboutPage(t),
    ],
  };
}

function machinesPage(t: SettingsTranslator): SettingsPageMeta {
  return {
    id: "machines",
    label: "Machines",
    icon: settingsIcon(Server),
    description:
      "Your machines and devices: this machine, the machines paired with it, and the phones and browsers that drive them.",
    entries: [
      {
        ...settingsLabel(t, "settings.nav.machines.entries.machine-name.label", "Machine name"),
        anchor: A.machineName,
        keywords: settingsKeywords(
          t,
          "settings.nav.machines.entries.machine-name.keywords",
          "computer, hostname, node, identifier, rename",
        ),
      },
      {
        ...settingsLabel(
          t,
          "settings.nav.machines.entries.capabilities.label",
          "Providers and Git on this machine",
        ),
        anchor: A.machineCapabilities,
        keywords: settingsKeywords(
          t,
          "settings.nav.machines.entries.capabilities.keywords",
          "installed, signed in, connected, version, capabilities",
        ),
      },
      {
        ...settingsLabel(
          t,
          "settings.nav.machines.entries.paired-machines.label",
          "Paired machines",
        ),
        anchor: A.pairedMachines,
        keywords: settingsKeywords(
          t,
          "settings.nav.machines.entries.paired-machines.keywords",
          "mesh, pair, add a machine, join, unpair, sync, server, cadencr serve, headless, online",
        ),
      },
      {
        ...settingsLabel(
          t,
          "settings.nav.machines.entries.devices.label",
          "Devices and remote access",
        ),
        anchor: A.machineDevices,
        keywords: settingsKeywords(
          t,
          "settings.nav.machines.entries.devices.keywords",
          "phone, tablet, browser, QR code, pair, revoke, remote access, keep awake",
        ),
      },
      {
        ...settingsLabel(
          t,
          "settings.nav.machines.entries.remote-details.label",
          "Remote access details",
        ),
        anchor: A.remoteAccessDetails,
        keywords: settingsKeywords(
          t,
          "settings.nav.machines.entries.remote-details.keywords",
          "addresses, certificate, fingerprint, tunnel, Tailscale, activity, audit",
        ),
      },
    ],
  };
}

function statsPage(t: SettingsTranslator): SettingsPageMeta {
  return {
    id: "stats",
    label: "Usage",
    icon: settingsIcon(BarChart3),
    description:
      "Provider-reported tokens and the messages you send, kept apart from your conversations: archiving or deleting one doesn't erase them.",
    entries: [
      {
        ...settingsLabel(t, "settings.nav.stats.entries.plan-limits.label", "Plan limits"),
        anchor: A.planLimits,
        keywords: settingsKeywords(
          t,
          "settings.nav.stats.entries.plan-limits.keywords",
          "quota, rate limit, usage limit, reset, 5-hour, weekly, credits, account",
        ),
      },
      {
        ...settingsLabel(t, "settings.nav.stats.entries.usage-stats.label", "Usage stats"),
        keywords: settingsKeywords(
          t,
          "settings.nav.stats.entries.usage-stats.keywords",
          "tokens, messages, chart",
        ),
      },
    ],
  };
}

function processesPage(t: SettingsTranslator): SettingsPageMeta {
  return {
    id: "processes",
    label: "Processes",
    icon: settingsIcon(Cpu),
    description:
      "Every process your conversations run on this machine, with the CPU and memory it uses now. 100% CPU is one full core. Cadencr itself is not counted, but the helpers it starts for each agent are.",
    entries: [
      {
        ...settingsLabel(
          t,
          "settings.nav.processes.entries.cpu-and-memory.label",
          "CPU and memory",
        ),
        keywords: settingsKeywords(
          t,
          "settings.nav.processes.entries.cpu-and-memory.keywords",
          "RAM, performance, slow, resources, PID, activity monitor, task manager, terminal, server",
        ),
      },
    ],
  };
}

function storagePage(t: SettingsTranslator): SettingsPageMeta {
  return {
    id: "storage",
    label: "Storage",
    icon: settingsIcon(HardDrive),
    description:
      "Cadencr always de-duplicates terminal output and moves pasted images to disk; neither loses anything. Compaction is the one pass that shortens content, and it is off until you turn it on.",
    entries: [
      {
        ...settingsLabel(
          t,
          "settings.nav.storage.entries.compact-archived-features.label",
          "Compact archived features",
        ),
        keywords: settingsKeywords(
          t,
          "settings.nav.storage.entries.compact-archived-features.keywords",
          "retention, cleanup, disk",
        ),
      },
    ],
  };
}

function guidesPage(t: SettingsTranslator): SettingsPageMeta {
  return {
    id: "guides",
    label: "Guides",
    icon: settingsIcon(Signpost),
    description: "Short explanations that point at the interface. Replay any of them here.",
    entries: [
      {
        ...settingsLabel(t, "settings.nav.guides.entries.show-guides.label", "Show guides"),
        anchor: A.guidesEnabled,
        keywords: settingsKeywords(
          t,
          "settings.nav.guides.entries.show-guides.keywords",
          "tour, tutorial, onboarding, help, tips, walkthrough, what's new, turn off, disable",
        ),
      },
      {
        ...settingsLabel(t, "settings.nav.guides.entries.all-guides.label", "All guides"),
        anchor: A.guidesList,
        keywords: settingsKeywords(
          t,
          "settings.nav.guides.entries.all-guides.keywords",
          "tour, tutorial, onboarding, help, tips, walkthrough, what's new, replay",
        ),
      },
    ],
  };
}

function aboutPage(t: SettingsTranslator): SettingsPageMeta {
  return {
    id: "about",
    label: "About",
    icon: settingsIcon(Info),
    description: "Version, updates and diagnostics.",
    entries: [
      {
        ...settingsLabel(
          t,
          "settings.nav.about.entries.check-for-updates.label",
          "Check for updates",
        ),
        keywords: settingsKeywords(
          t,
          "settings.nav.about.entries.check-for-updates.keywords",
          "version, upgrade",
        ),
      },
      {
        ...settingsLabel(
          t,
          "settings.nav.about.entries.export-diagnostics.label",
          "Export diagnostics",
        ),
        anchor: A.diagnostics,
        keywords: settingsKeywords(
          t,
          "settings.nav.about.entries.export-diagnostics.keywords",
          "logs, bug report",
        ),
      },
      {
        ...settingsLabel(
          t,
          "settings.nav.about.entries.privacy-and-telemetry.label",
          "Privacy and telemetry",
        ),
        anchor: A.telemetry,
        keywords: settingsKeywords(
          t,
          "settings.nav.about.entries.privacy-and-telemetry.keywords",
          "sentry, posthog, analytics, consent, anonymous, identity, usage",
        ),
      },
    ],
  };
}
