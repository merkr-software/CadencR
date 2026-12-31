import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useListProjects, type Schedule } from "@/api/generated";
import { ScheduleEditorDialog } from "@/components/schedules/ScheduleEditorDialog";
import { useSchedules } from "@/hooks/useSchedules";
import type { HomeConversation } from "./home-conversation";

const EditScheduleContext = createContext<(schedule: Schedule) => void>(() => {});

/** Opens the editor of one of the conversation's schedules. */
export function useEditSchedule(): (schedule: Schedule) => void {
  return useContext(EditScheduleContext);
}

/**
 * The editor lives above the sections: the schedules' own goes away when the
 * last one has run, and would take the changes being typed with it.
 */
export function HomeScheduleEditor({
  conversation,
  children,
}: {
  conversation: HomeConversation;
  children: ReactNode;
}): ReactElement {
  const [editing, setEditing] = useState<Schedule | null>(null);
  const [open, setOpen] = useState(false);
  const edit = useCallback((schedule: Schedule): void => {
    setEditing(schedule);
    setOpen(true);
  }, []);
  return (
    <EditScheduleContext.Provider value={edit}>
      {children}
      {editing && (
        <Editor conversation={conversation} schedule={editing} open={open} onOpenChange={setOpen} />
      )}
    </EditScheduleContext.Provider>
  );
}

function Editor({
  conversation: { featureId, projectId, active },
  schedule,
  open,
  onOpenChange,
}: {
  conversation: HomeConversation;
  schedule: Schedule;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const { save, remove } = useSchedules({ feature_id: featureId }, active);
  const projects = useListProjects().data;
  const lockedConversation = useMemo(() => ({ featureId, projectId }), [featureId, projectId]);
  return (
    <ScheduleEditorDialog
      open={open}
      onOpenChange={onOpenChange}
      schedule={schedule}
      lockedConversation={lockedConversation}
      projects={projects ?? []}
      onSave={save}
      onDelete={remove}
    />
  );
}
