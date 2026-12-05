import { displayComponents, layoutComponents } from "@/lib/generative-ui/catalog-components";
import { controlComponents, ideComponents } from "@/lib/generative-ui/catalog-controls";

/**
 * Every `cadencr-ui` component with its props schema: what the registry
 * renders. The agent guide's catalog (`catalog.ts`) builds on it, but the
 * renderer never loads the guide.
 */
export const uiComponents = {
  ...layoutComponents,
  ...displayComponents,
  ...controlComponents,
  ...ideComponents,
} as const;

export type UiComponentName = keyof typeof uiComponents;
