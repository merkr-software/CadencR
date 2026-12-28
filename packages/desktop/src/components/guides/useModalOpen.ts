import { useSyncExternalStore } from "react";
import { isModalOpen, MODAL_OPEN_ATTRIBUTE } from "@/components/ui/modal-shield";

function subscribe(listener: () => void): () => void {
  const observer = new MutationObserver(listener);
  observer.observe(document.body, { attributes: true, attributeFilter: [MODAL_OPEN_ATTRIBUTE] });
  return () => observer.disconnect();
}

export function useModalOpen(): boolean {
  return useSyncExternalStore(subscribe, isModalOpen);
}
