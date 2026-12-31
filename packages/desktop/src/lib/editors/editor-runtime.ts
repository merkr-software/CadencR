import { translateUi } from "@/lib/i18n/ui";
import { toast } from "@/lib/toast";
import { apiErrorMessage } from "@/lib/api-errors";
import { builtinNeovimEditor } from "@/components/editor/neovim/editor-adapter";
import { EditorNavigationController } from "./editor-navigation";
import { editorSurfaces } from "./editor-surfaces";

export const editorNavigation = new EditorNavigationController({
  surfaces: editorSurfaces,
  builtin: builtinNeovimEditor,
  report: (error) =>
    toast.error(
      translateUi(
        "workspace.editor.openEditorFile.openFailed",
        "Could not open the selected editor",
      ),
      {
        description: apiErrorMessage(
          error,
          translateUi("workspace.editor.openEditorFile.cannotOpen", "Cannot open file"),
        ),
      },
    ),
});
