import type { DiffComment } from "./DiffCommentWidget";

export interface CommentLineData {
  lineNumber: number;
  comments: DiffComment[];
}

export interface ActiveWidget {
  lineNumber: number;
  side?: "old" | "new";
}

export interface CommentCallbacks {
  onSubmit: (lineNumber: number, content: string) => void;
  onClose: () => void;
  onEdit: (id: number, content: string) => void;
  onDelete: (id: number) => void;
}
