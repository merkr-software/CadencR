import type { QuotaLevel } from "@/lib/quota/quota-model";

/** Neutral until a limit asks for attention: a full plan is no achievement. */
export const QUOTA_TONE: Record<QuotaLevel, string> = {
  ok: "var(--muted-foreground)",
  warning: "var(--acc-yellow)",
  critical: "var(--acc-orange)",
  reached: "var(--acc-red)",
};
