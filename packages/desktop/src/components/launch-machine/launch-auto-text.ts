import type { UiTranslator } from "@/lib/i18n/ui";
import { chosenEntry, entryLine } from "@/lib/mesh/placement";
import type { PlacementState } from "@/hooks/usePlacement";

/** The picker's token while Auto chooses: "Auto · devbox-01", or "Auto" until it knows. */
export function autoLabel(placement: PlacementState, t: UiTranslator): string {
  const auto = t("mesh.placement.auto", "Auto");
  if (placement.status !== "ready" || !placement.answer.chosen) return auto;
  return t("mesh.placement.autoOn", "Auto · {{machine}}", {
    machine: placement.answer.chosen.name,
  });
}

/** Auto's second line in the menu: what it would choose and why, or why it cannot. */
export function autoDetail(placement: PlacementState, t: UiTranslator): string {
  switch (placement.status) {
    case "idle":
      return t("mesh.placement.autoHint", "Picks the best machine when you send");
    case "loading":
      return t("mesh.placement.choosing", "Choosing a machine…");
    case "error":
      return t("mesh.placement.unavailable", "Couldn't ask which machine fits");
    case "ready": {
      const entry = chosenEntry(placement.answer);
      if (!entry) return t("mesh.placement.noEligible", "No machine can take it now");
      const why = entryLine(entry, t);
      return why
        ? t("mesh.placement.choice", "{{machine}} — {{why}}", { machine: entry.name, why })
        : entry.name;
    }
  }
}
