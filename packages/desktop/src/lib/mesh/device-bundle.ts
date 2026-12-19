import { z } from "zod";
import { getDeviceBundle } from "@/api/generated";

const bundleErrorSchema = z.object({ code: z.string(), message: z.string() });

const bundleMachineSchema = z.object({
  node_id: z.string().min(1),
  name: z.string(),
  is_self: z.boolean(),
  online: z.boolean(),
  urls: z.array(z.string()),
  fingerprint: z.string().nullish(),
  device_token: z.string().nullish(),
  error: bundleErrorSchema.nullish(),
});

const deviceBundleSchema = z.object({
  device_uuid: z.string(),
  machines: z.array(bundleMachineSchema),
});

export type BundleMachineEntry = z.infer<typeof bundleMachineSchema>;
export type DeviceBundleData = z.infer<typeof deviceBundleSchema>;

/**
 * This device's bundle from the machine it talks to (`GET
 * /api/mesh/device-bundle`): every machine, with this device's token on each
 * (none for the machine called, whose credential the client keeps). `refresh`
 * names a machine that refused the token it holds. Validated: the answer
 * decides where tokens are sent.
 */
export async function fetchDeviceBundle(refresh?: string): Promise<DeviceBundleData> {
  const raw: unknown = await getDeviceBundle(refresh ? { refresh } : undefined);
  return deviceBundleSchema.parse(raw);
}
