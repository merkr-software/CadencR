import { useState, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useCadencr } from "@cadencr/tab-sdk/react";
import { Button, cn } from "@cadencr/tab-kit";

import { asPageError } from "@/lib/errors";
import { usePageShortcut } from "@/lib/shortcuts";

export function RefreshButton({
  onScreen = true,
  refreshing,
  onRefresh,
}: {
  onScreen?: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}): ReactElement {
  const keys = usePageShortcut("refresh", () => {
    if (onScreen && !refreshing) onRefresh();
  });
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label="Refresh"
      title={`Refresh${keys}`}
      disabled={refreshing}
      onClick={onRefresh}
    >
      <RefreshCw aria-hidden className={cn(refreshing && "motion-safe:animate-spin")} />
    </Button>
  );
}

/** Reads again everything the opened issue or pull request shows. */
export function RefreshAll(): ReactElement {
  const client = useCadencr();
  const queries = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    try {
      await queries.refetchQueries({ type: "active" }, { throwOnError: true });
    } catch (error) {
      void client.ui.toast({
        title: "Some of it could not be refreshed",
        description: asPageError(error).message,
        variant: "error",
      });
    } finally {
      setRefreshing(false);
    }
  };
  return <RefreshButton refreshing={refreshing} onRefresh={() => void refresh()} />;
}
