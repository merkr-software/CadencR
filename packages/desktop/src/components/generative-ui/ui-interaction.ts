import { useStateStore } from "@json-render/react";
import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import type { z } from "zod";
import type { UiComponentName, uiComponents } from "@/lib/generative-ui/ui-components";

/**
 * How a widget may be used right now: `live` takes input; `streaming` is
 * still being written (its actions are not final); `locked` sent its answer
 * (or is sending it). Only a `live` widget takes input, submits or offers a
 * terminal command; a locked one still opens files and copies text.
 */
export type UiInteractionMode = "live" | "streaming" | "locked";

export const UiInteractionContext = createContext<UiInteractionMode>("live");

/**
 * Whether a `Card` sits inside another element (`true` by default). Only a
 * root `Card` receives `false` from `GenerativeUiWidget`, dropping its outer
 * frame while resetting its own children back to `true`.
 */
export const UiNestedCardContext = createContext(true);

export function useUiInteractionMode(): UiInteractionMode {
  return useContext(UiInteractionContext);
}

export function useUiInteractive(): boolean {
  return useContext(UiInteractionContext) === "live";
}

export type UiProps<K extends UiComponentName> = z.infer<(typeof uiComponents)[K]["props"]>;

/** What a registry component receives: Zod-validated props, rendered children, events. */
export interface UiComponentArgs<K extends UiComponentName> {
  props: UiProps<K>;
  children?: ReactNode;
  emit: (event: string) => void;
  bindings?: Record<string, string>;
}

export type UiComponent<K extends UiComponentName> = ComponentType<UiComponentArgs<K>>;

/**
 * A control's value: written to state when the prop is bound
 * (`$bindState` / `$bindItem`), otherwise kept locally from its initial prop.
 */
export function useControlValue<T>(
  propValue: T,
  bindingPath: string | undefined,
): [T, (next: T) => void] {
  const { set } = useStateStore();
  const [local, setLocal] = useState(propValue);
  const write = useCallback(
    (next: T) => {
      if (bindingPath) set(bindingPath, next);
      else setLocal(next);
    },
    [bindingPath, set],
  );
  return [bindingPath ? propValue : local, write];
}
