import type { UiTranslator } from "@/lib/i18n/ui";

/** The OS name people know; an unknown one as the service reported it. */
export function operatingSystemLabel(os: string, t: UiTranslator): string {
  switch (os) {
    case "macos":
      return t("settings.machines.os.macos", "macOS");
    case "linux":
      return t("settings.machines.os.linux", "Linux");
    default:
      return os;
  }
}
