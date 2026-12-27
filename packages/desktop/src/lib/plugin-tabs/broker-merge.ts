import { z } from "zod";

import { MergeAction, MergeMethod } from "@/api/generated";
import { isSafeExternalUrl } from "@/lib/safe-url";

import { BrokerError, badRequest } from "./broker-errors";
import { SELF } from "./broker-http";
import { parseParams, type BrokerRuntime } from "./broker-runtime";
import { requestConfirmation } from "./runtime-store";

/**
 * Says to the service that the user confirmed. It refuses a merge without it,
 * and a guest cannot set a header: whatever way a page finds to spell the
 * route, only a merge the user saw goes through.
 */
const CONFIRMED_HEADER = "x-cadencr-confirmed";
const MERGE_PATH = new RegExp(`^${SELF}/pulls/([1-9]\\d{0,14})/merge$`);

const choiceSchema = z.object({
  action: z.enum(MergeAction),
  method: z.enum(MergeMethod).nullish(),
  delete_source_branch: z.boolean().optional(),
});

function jsonOf(body: string | undefined): unknown {
  try {
    return JSON.parse(body ?? "null");
  } catch {
    throw badRequest("The body of a merge is not JSON");
  }
}

/**
 * The headers of an `api.request`. For a merge, Cadencr first shows the user
 * what is about to be merged and how, read from the request itself: a page's
 * own button proves nothing (docs/CUSTOM_TABS.md §11.6).
 */
export async function confirmedHeaders(
  request: { method: string; path: string; query?: Record<string, string>; body?: string },
  runtime: BrokerRuntime,
): Promise<Record<string, string> | undefined> {
  const number = request.method === "POST" ? MERGE_PATH.exec(request.path)?.[1] : undefined;
  if (number === undefined) return undefined;
  const { scopes } = await runtime.grant.get();
  // The service says no: there is nothing to ask.
  if (!scopes.includes("pulls:merge")) return undefined;
  if (!runtime.page?.isVisible()) {
    throw new BrokerError("CAPABILITY_DENIED", "Only a page on screen can ask for a merge");
  }
  const repository = request.query?.repository;
  if (!repository || !isSafeExternalUrl(repository)) {
    throw badRequest("A merge names the repository it is about");
  }
  const choice = parseParams(choiceSchema, jsonOf(request.body), "a merge");
  const confirmed = await requestConfirmation(runtime, {
    kind: "merge",
    repository,
    number: Number(number),
    action: choice.action,
    method: choice.method ?? null,
    deletesBranch: choice.delete_source_branch ?? false,
  });
  if (!confirmed) throw new BrokerError("USER_DECLINED", "The user did not confirm the merge");
  return { [CONFIRMED_HEADER]: "merge" };
}
