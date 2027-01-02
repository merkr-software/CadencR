import { z } from "zod";

import { getRuntimeConfig } from "../runtime-config";

const TIMEOUT_MS = 3000;
const featureSchema = z.object({ project_id: z.number().int() });
const workingDirSchema = z.object({ path: z.string().min(1) });

async function readService<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const { baseUrl, authToken } = getRuntimeConfig();
  if (!authToken) throw new Error("Service credential is unavailable.");
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { "x-cadencr-token": authToken },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Conversation folder returned HTTP ${response.status}.`);
  return schema.parse(await response.json());
}

/** The folder where the conversation that owns a Browser scope works now. */
export async function conversationWorkingDir(scopeId: number): Promise<string> {
  const { project_id: projectId } = await readService(`/api/features/${scopeId}`, featureSchema);
  const { path } = await readService(
    `/api/features/${scopeId}/working-dir?project_id=${projectId}`,
    workingDirSchema,
  );
  return path;
}
