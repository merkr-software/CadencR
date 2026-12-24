import { useIsTouchDevice } from "@/hooks/useIsTouchDevice";
import { useSidebarOption } from "@/stores/sidebar-config-store";

/** Touch layouts reopen a hidden sidebar from the header or drawer. */
export function useSidebarRailMode(isMobile: boolean) {
  const rail = useSidebarOption("rail");
  const touch = useIsTouchDevice();
  return rail === "zen" && (isMobile || touch) ? "none" : rail;
}
