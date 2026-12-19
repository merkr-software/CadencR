/** The location already shows Settings at `section`. */
export function showsSettingsSection(
  location: { pathname: string; search: unknown },
  section: string,
): boolean {
  const { search } = location;
  return (
    location.pathname === "/settings" &&
    typeof search === "object" &&
    search !== null &&
    "section" in search &&
    search.section === section
  );
}

/**
 * The settings page scrolls to a section when `section` changes. A link to
 * the section already shown changes nothing, so its caller scrolls here.
 */
export function scrollToSettingsSection(section: string): void {
  document.getElementById(section)?.scrollIntoView({ block: "start" });
}

/** Open Settings at `section` (a page or an anchor), from outside the router's tree. */
export async function openSettingsSection(section: string): Promise<void> {
  // Imported lazily: the router's route tree imports the settings page, which
  // imports the callers of this module.
  const { router } = await import("@/router");
  const shown = showsSettingsSection(router.state.location, section);
  await router.navigate({ to: "/settings", search: { section } });
  if (shown) scrollToSettingsSection(section);
}
