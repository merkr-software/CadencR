/**
 * The shapes main accepts from the renderer for its calls to the other
 * machines of the mesh (`mesh-peer-wire.ts` derives their types). Apart, so
 * the preload, which only forwards them, does not bundle Zod.
 */
import { z } from "zod";

export const meshPeerRequestIdSchema = z.string().min(1).max(64);

export const meshPeerFetchRequestSchema = z.object({
  /** `https://host[:port]/…` of a paired machine. */
  url: z.string(),
  method: z.string().min(1).max(16),
  headers: z.array(z.tuple([z.string(), z.string()])).max(128),
  body: z.instanceof(Uint8Array).nullable(),
});

export const meshPeerSocketRequestSchema = z.object({
  /** `wss://host[:port]/…` of a paired machine. */
  url: z.string(),
  protocols: z.array(z.string()).max(8),
});

/** Renderer to main, on a socket's port. */
export const meshPeerSocketCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("send"), data: z.string() }),
  z.object({ type: z.literal("close"), code: z.number().int(), reason: z.string() }),
]);
