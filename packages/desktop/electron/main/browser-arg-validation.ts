import { BROWSER_ERROR } from "./browser-bridge-errors";
import type { BrowserBounds } from "./browser-types";

export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`Expected ${label}.`);
  return value;
}

export function requiredNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Expected ${label}.`);
  return value;
}

export function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function positiveInt(value: unknown, fallback: number): number {
  const parsed = optionalNumber(value);
  return parsed !== undefined && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function parseBounds(value: unknown): BrowserBounds {
  if (!value || typeof value !== "object") throw new Error("Expected browser bounds.");
  const record = value as Record<string, unknown>;
  return {
    x: requiredNumber(record.x, "x"),
    y: requiredNumber(record.y, "y"),
    width: requiredNumber(record.width, "width"),
    height: requiredNumber(record.height, "height"),
  };
}

export function requiredRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Expected ${label}.`);
  return value as Record<string, unknown>;
}

export function parseClip(value: unknown): BrowserBounds | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object") throw new Error(BROWSER_ERROR.invalidClip);
  const record = value as Record<string, unknown>;
  return {
    x: requiredNumber(record.x, "clip.x"),
    y: requiredNumber(record.y, "clip.y"),
    width: requiredNumber(record.width, "clip.width"),
    height: requiredNumber(record.height, "clip.height"),
  };
}
