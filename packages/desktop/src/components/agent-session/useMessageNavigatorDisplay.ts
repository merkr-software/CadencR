import { useMemo } from "react";
import { useSetting } from "@/hooks/useSetting";
import {
  AGENT_MESSAGE_NAVIGATOR_RANGE_SETTING_KEY,
  AGENT_MESSAGE_NAVIGATOR_SETTING_KEY,
  AGENT_STICKY_PROMPT_SETTING_KEY,
  parseAgentMessageNavigator,
  type MessageNavigatorDisplay,
} from "@/lib/agent-message-navigator";

/**
 * The navigator's reading aids the user keeps on (Settings → Appearance →
 * Agent transcript), as one object that only changes with a setting.
 */
export function useMessageNavigatorDisplay(): MessageNavigatorDisplay {
  const rail = parseAgentMessageNavigator(useSetting(AGENT_MESSAGE_NAVIGATOR_SETTING_KEY).value);
  const visibleRange = parseAgentMessageNavigator(
    useSetting(AGENT_MESSAGE_NAVIGATOR_RANGE_SETTING_KEY).value,
  );
  const stickyPrompt = parseAgentMessageNavigator(
    useSetting(AGENT_STICKY_PROMPT_SETTING_KEY).value,
  );
  return useMemo(() => ({ rail, visibleRange, stickyPrompt }), [rail, visibleRange, stickyPrompt]);
}
