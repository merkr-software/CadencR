import { defineCatalog, type BuiltInAction, type Schema } from "@json-render/core";
import { schema as reactSchema } from "@json-render/react/schema";
import { uiActions, LOCAL_STATE_ACTIONS } from "@/lib/generative-ui/catalog-actions";
import { cadencrUiPromptTemplate } from "@/lib/generative-ui/catalog-prompt";
import { uiComponents } from "@/lib/generative-ui/ui-components";

const localStateActions: BuiltInAction[] = (reactSchema.builtInActions ?? []).filter((action) =>
  (LOCAL_STATE_ACTIONS as readonly string[]).includes(action.name),
);

/**
 * json-render's React element-tree schema with CadencR's own prompt (the
 * fence, the allowlisted actions, no data-fetching `watch`) and only the
 * built-in actions that stay inside the widget's state.
 */
const cadencrUiSchema: Schema<typeof reactSchema.definition> = {
  ...reactSchema,
  builtInActions: localStateActions,
  promptTemplate: cadencrUiPromptTemplate,
};

export const cadencrUiCatalog = defineCatalog(cadencrUiSchema, {
  components: uiComponents,
  actions: uiActions,
});
