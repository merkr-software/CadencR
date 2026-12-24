/** Which limit stands for each provider in the sidebar, when the user chose one. */
import { z } from "zod";
import { parseJsonSetting } from "@/lib/json-setting";

export const SIDEBAR_LIMITS_SETTING = "quota_sidebar_limits";

/** Provider id to window id. A provider that isn't listed shows its lowest limit. */
export type SidebarLimits = Readonly<Record<string, string>>;

const NONE: SidebarLimits = {};

/** The service answers a malformed value with an error, or in the bulk list as unset. */
export function parseSidebarLimits(raw: string | null | undefined): SidebarLimits {
  return (
    parseJsonSetting(raw, z.record(z.string(), z.string()), "an object of limit ids").value ?? NONE
  );
}

/** Null goes back to the lowest limit. */
export function withSidebarLimit(
  limits: SidebarLimits,
  provider: string,
  windowId: string | null,
): SidebarLimits {
  const { [provider]: _previous, ...others } = limits;
  return windowId == null ? others : { ...others, [provider]: windowId };
}
