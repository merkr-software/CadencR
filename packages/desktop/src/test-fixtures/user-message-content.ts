import type { PromptAttachmentKind } from "@/lib/prompt-attachments";
import type { PromptAttachmentPayload } from "@/types/agent-types";

type UserMessageContentBlock =
  | { type: "text"; text: string }
  | {
      type: "image";
      source: { type: "base64"; media_type: string; data: string };
    }
  | {
      type: "attachment";
      file_name: string;
      kind: PromptAttachmentKind;
      media_type: string;
      data?: string;
    };

/** The `content` of a user_message row as the service stores it: plain text, or JSON with attachments. */
export function buildUserMessageContent(
  text: string,
  attachments?: PromptAttachmentPayload[],
): string {
  if (!attachments || attachments.length === 0) return text;
  const blocks: UserMessageContentBlock[] = text.length > 0 ? [{ type: "text", text }] : [];
  for (const attachment of attachments) {
    if (attachment.kind === "image") {
      blocks.push({
        type: "image",
        source: { type: "base64", media_type: attachment.mimeType, data: attachment.base64 },
      });
      continue;
    }
    blocks.push({
      type: "attachment",
      file_name: attachment.fileName,
      kind: attachment.kind,
      media_type: attachment.mimeType,
      data: attachment.base64,
    });
  }
  return JSON.stringify(blocks);
}
