import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const serverLoadSchema = z.object({
  // share of the GPU's time this server's process used since the previous sample, 0-100
  gpu: z.number().optional(),
  // from --metrics; mlx-serve counts chat requests here, not /v1/embeddings
  running: z.number().optional(),
  waiting: z.number().optional(),
  // the server's process memory from --metrics, in MB
  memMb: z.number().optional(),
});

export const sampleSchema = z.object({
  t: z.number(),
  // macOS "Device Utilization %" for the whole GPU
  gpu: z.number().optional(),
  // 1-minute load average
  cpu: z.number(),
  // the processes that used the most GPU time since the previous sample
  top: z.array(z.object({ name: z.string(), pct: z.number() })),
  servers: z.record(z.string(), serverLoadSchema),
  // GB; used counts app memory, wired and compressed like Activity Monitor. pressure: 1 normal, 2 warning, 4 critical
  mem: z.object({ used: z.number(), total: z.number(), swap: z.number(), pressure: z.number() }).optional(),
  // share of all cores' time since the previous sample: apps (user, nice) and kernel (sys, irq), 0-100
  cpuUse: z.object({ user: z.number(), system: z.number() }).optional(),
});

export type Sample = z.infer<typeof sampleSchema>;
export type ServerLoad = z.infer<typeof serverLoadSchema>;

export const TIMELINE_HOURS = [1, 6, 24] as const;

export const readTimeline = defineRpc({
  name: "mlx.timeline",
  input: z.object({ hours: z.union([z.literal(1), z.literal(6), z.literal(24)]) }),
  output: z.object({
    from: z.number(),
    bucketMs: z.number(),
    buckets: z.number(),
    // one point per bucket that has samples; a bucket with none is a gap, not zero
    points: z.array(sampleSchema),
    cores: z.number(),
  }),
});

/** The part of a point's GPU load that mlx-serve servers account for, never more than the whole. */
export function mlxShare(point: Sample): number {
  const servers = Object.values(point.servers).reduce((sum, load) => sum + (load.gpu ?? 0), 0);
  return Math.min(point.gpu ?? 0, servers);
}

/** The sidebar label while the GPU has stayed at 90% or more for over a minute, otherwise null. */
export function busyLabel(load: { gpu?: number; busySince?: number } | undefined, now: number): string | null {
  if (load?.busySince === undefined || load.gpu === undefined) return null;
  return `GPU ${load.gpu}% for ${Math.max(1, Math.round((now - load.busySince) / 60_000))} min`;
}

export type BarTone = "normal" | "warn" | "critical";

/** How busy the CPU really was, with the kernel's share as the highlighted part; null before CPU use was sampled. */
export function cpuBar(point: Sample): { total: number; part: number; tone: BarTone } | null {
  if (!point.cpuUse) return null;
  const total = Math.round((point.cpuUse.user + point.cpuUse.system) * 10) / 10;
  return { total, part: point.cpuUse.system, tone: total >= 90 ? "warn" : "normal" };
}

/** Used memory and the part of it mlx servers hold, as percentages of the total, toned by macOS memory pressure. */
export function memoryBar(point: Sample): { total: number; part: number; tone: BarTone } {
  const mem = point.mem;
  if (!mem || mem.total <= 0) return { total: 0, part: 0, tone: "normal" };
  const pct = (gb: number) => Math.round((gb / mem.total) * 1000) / 10;
  const mlxGb = Object.values(point.servers).reduce((sum, load) => sum + (load.memMb ?? 0), 0) / 1024;
  const total = pct(mem.used);
  return { total, part: Math.min(total, pct(mlxGb)), tone: mem.pressure >= 4 ? "critical" : mem.pressure >= 2 ? "warn" : "normal" };
}
