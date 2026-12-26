import { useCallback } from "react";
import type { PluginPullFile } from "@cadencr/tab-sdk/api";

import { useReviewTools } from "./context";
import { printOf, useViewed, type ViewedStore } from "./useDraftReview";

export interface ReadFiles extends Pick<ViewedStore, "error" | "retry"> {
  isViewed: (file: PluginPullFile) => boolean;
  onViewed: (file: PluginPullFile, viewed: boolean) => void;
}

/**
 * Which files the user read, as long as they stay the same. What counts is
 * the whole change of a file, whichever part of it is on screen.
 */
export function useReadFiles(whole: Map<string, PluginPullFile>): ReadFiles {
  const { pull } = useReviewTools();
  const { viewed, mark, error, retry } = useViewed(pull);
  const print = useCallback(
    (file: PluginPullFile): string => {
      const { patch, status } = whole.get(file.path) ?? file;
      return printOf(patch ?? status);
    },
    [whole],
  );
  const isViewed = useCallback(
    (file: PluginPullFile) => viewed[file.path] === print(file),
    [print, viewed],
  );
  const onViewed = useCallback(
    (file: PluginPullFile, read: boolean) => mark(file.path, read ? print(file) : null),
    [mark, print],
  );
  return { isViewed, onViewed, error, retry };
}
