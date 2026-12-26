/**
 * What the routed area shows, read from the leaf match's pathname alone (a
 * leaf selector: the search changes on every tab focus and must not re-render
 * the stage).
 */

/** The `ws-session` page: every conversation shares this key. */
export const CONVERSATION_CONTENT_KEY = "/ws-session";
/** The list and every detail page of the marketplace share this key. */
const MARKETPLACE_CONTENT_KEY = "/marketplace";
/** `#/`: the phone layout's inbox (or, with `?projectId=`, the project's restore). */
export const HOME_CONTENT_KEY = "/";

/**
 * What the routed page is keyed on. Every conversation shares one key: the
 * conversation layer keeps its workspaces mounted across a switch
 * (`WorkspacePool`), so a switch must re-render that page, not remount it. The
 * marketplace shares one too: its layout holds the installs under way and the
 * question they end on, and keys its own pages (`MarketplaceStage`).
 */
export function routedContentKey(pathname: string): string {
  if (pathname.startsWith("/ws-session/")) return CONVERSATION_CONTENT_KEY;
  if (pathname.startsWith(`${MARKETPLACE_CONTENT_KEY}/`)) return MARKETPLACE_CONTENT_KEY;
  return pathname;
}

export interface StageLayout {
  /** The workspace pool stays mounted: on a conversation, and on the phone inbox it returns from. */
  keepConversations: boolean;
  /** A conversation is on screen. */
  conversationShown: boolean;
}

/**
 * The stage for a page. The pool outlives the phone inbox so the way back to
 * a conversation is a flip, not a cold mount; any other page (settings, the
 * desktop home that redirects) unmounts it, as before.
 */
export function stageLayout(contentKey: string, phone: boolean): StageLayout {
  const conversationShown = contentKey === CONVERSATION_CONTENT_KEY;
  const phoneHome = phone && contentKey === HOME_CONTENT_KEY;
  return {
    keepConversations: conversationShown || phoneHome,
    conversationShown,
  };
}

/** How what the stage shows next fades in (`RoutedStage`, `ConversationLayer`). */
export const STAGE_FADE_IN = "animate-in fade-in-0 duration-200 ease-out";

const LEGACY_FEATURE_PAGE = /^\/projects\/[^/]+\/features\/[^/]+$/;

/**
 * A page the app only passes through while it restores the last conversation
 * at launch: the desktop home and the legacy feature page both redirect.
 */
export function isRestoreStep(contentKey: string, phone: boolean): boolean {
  return (!phone && contentKey === HOME_CONTENT_KEY) || LEGACY_FEATURE_PAGE.test(contentKey);
}
