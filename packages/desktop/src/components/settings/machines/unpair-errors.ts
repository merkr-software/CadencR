import { isAxiosError } from "axios";
import { z } from "zod";
import { apiErrorCode } from "@/lib/api-errors";

/** The service refused to unpair a machine still missing revocations (`docs/MESH.md`). */
export const UNPAIR_REVOCATIONS_PENDING = "MESH_UNPAIR_REVOCATIONS_PENDING";

/** Why an unpairing was refused: the machine could not be told of revocations it lacks. */
export interface UnpairRefusal {
  /** Revocations it has not received, when the service said how many. */
  pending: number | null;
  /** Why it could not be told now (unreachable, no address), in the service's words. */
  cause: string | null;
}

const refusalBody = z.object({
  details: z
    .object({
      pending: z.number().int().nonnegative(),
      error: z.string().nullish(),
    })
    .nullish(),
});

/**
 * The refusal behind a failed `DELETE /api/mesh/nodes/{id}`, or `null` for
 * another failure. A body whose details cannot be read still counts as one:
 * the code alone says that unpairing anyway is the way out.
 */
export function unpairRefusal(error: unknown): UnpairRefusal | null {
  if (apiErrorCode(error) !== UNPAIR_REVOCATIONS_PENDING) return null;
  const body = refusalBody.safeParse(isAxiosError(error) ? error.response?.data : undefined);
  const details = body.success ? body.data.details : null;
  const cause = details?.error?.trim();
  return { pending: details?.pending ?? null, cause: cause ? cause : null };
}
