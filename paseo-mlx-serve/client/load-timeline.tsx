import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { cpuBar, memoryBar, mlxShare, readTimeline, TIMELINE_HOURS, type BarTone, type Sample } from "../shared/timeline";

type Theme = PluginHostProps["theme"];
type Hours = (typeof TIMELINE_HOURS)[number];
type Bar = { total: number; part: number; tone: BarTone };

const CHART_HEIGHT = 64;
const BUSY_PCT = 90;
const PRESSURE_LABEL: Record<number, string> = { 1: "normal", 2: "warning", 4: "critical" };

function clock(t: number, seconds: boolean): string {
  return new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: seconds ? "2-digit" : undefined });
}

const gpuBar = (point: Sample): Bar => ({ total: point.gpu ?? 0, part: mlxShare(point), tone: (point.gpu ?? 0) >= BUSY_PCT ? "warn" : "normal" });

function BarRow(props: {
  title: string;
  summary: string;
  theme: Theme;
  buckets: number;
  bar: (index: number) => Bar | null;
  guidePct?: number;
  partColor?: string;
  selected: number | null;
  onSelect: (index: number | null) => void;
}) {
  const c = props.theme.colors;
  const toneColor = (tone: BarTone) => (tone === "critical" ? c.statusDanger : tone === "warn" ? c.statusWarning : c.foregroundMuted);
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>{props.title}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{props.summary}</Text>
      </View>
      <View style={{ height: CHART_HEIGHT, flexDirection: "row", alignItems: "flex-end", backgroundColor: c.surface0, borderRadius: 4 }} onPointerLeave={() => props.onSelect(null)}>
        {props.guidePct !== undefined ? (
          <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, bottom: (CHART_HEIGHT * props.guidePct) / 100, borderTopWidth: 1, borderColor: c.statusWarning, opacity: 0.4 }} />
        ) : null}
        {Array.from({ length: props.buckets }, (_, index) => {
          const bar = props.bar(index);
          return (
            <Pressable
              key={index}
              onHoverIn={() => props.onSelect(index)}
              onPress={() => props.onSelect(index)}
              style={{ flex: 1, height: "100%", justifyContent: "flex-end", opacity: props.selected === null || props.selected === index ? 1 : 0.55 }}
            >
              {bar ? (
                <>
                  <View style={{ height: `${bar.total - bar.part}%`, backgroundColor: toneColor(bar.tone), opacity: bar.tone === "normal" ? 0.6 : 1 }} />
                  <View style={{ height: `${bar.part}%`, backgroundColor: props.partColor ?? c.accent }} />
                </>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Detail({ point, cores, theme, seconds }: { point: Sample; cores: number; theme: Theme; seconds: boolean }) {
  const c = theme.colors;
  const servers = Object.entries(point.servers).filter(
    ([, load]) => (load.gpu ?? 0) >= 1 || (load.running ?? 0) > 0 || (load.waiting ?? 0) > 0 || (load.memMb ?? 0) > 0,
  );
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ color: c.foreground, fontSize: 12 }}>
        {clock(point.t, seconds)} · GPU {point.gpu === undefined ? "unknown" : `${point.gpu}%`} · CPU{" "}
        {point.cpuUse ? `${cpuBar(point)?.total}% (apps ${point.cpuUse.user}%, kernel ${point.cpuUse.system}%), ` : ""}load {point.cpu} of {cores} cores
        {point.mem ? ` · memory ${point.mem.used} of ${point.mem.total} GB, swap ${point.mem.swap} GB, pressure ${PRESSURE_LABEL[point.mem.pressure] ?? point.mem.pressure}` : ""}
      </Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
        {point.top.length ? `GPU: ${point.top.map((p) => `${p.name} ${p.pct}%`).join(" · ")}` : "No app used the GPU noticeably."}
      </Text>
      {servers.length ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
          {servers
            .map(([name, load]) =>
              [
                `${name}: ${load.gpu ?? 0}% GPU`,
                load.memMb !== undefined ? `${(load.memMb / 1024).toFixed(1)} GB` : null,
                load.running ? `${load.running} running` : null,
                load.waiting ? `${load.waiting} waiting` : null,
              ]
                .filter(Boolean)
                .join(", "),
            )
            .join(" · ")}
        </Text>
      ) : null}
    </View>
  );
}

export function LoadTimeline({ theme }: { theme: Theme }) {
  const c = theme.colors;
  const [hours, setHours] = useState<Hours>(1);
  const [selected, setSelected] = useState<number | null>(null);
  const read = useRpc(readTimeline);
  const query = useQuery({ queryKey: ["mlx-timeline", hours], queryFn: () => read({ hours }), refetchInterval: hours === 1 ? 10_000 : 60_000 });
  const timeline = query.data;

  const byBucket = useMemo(() => {
    const map = new Map<number, Sample>();
    if (timeline) for (const point of timeline.points) map.set(Math.round((point.t - timeline.from) / timeline.bucketMs), point);
    return map;
  }, [timeline]);

  const latest = timeline?.points.at(-1);
  const shown = selected !== null ? byBucket.get(selected) : latest;
  const seconds = hours === 1;
  const cores = timeline?.cores ?? 0;
  const rowProps = { theme, buckets: timeline?.buckets ?? 0, selected, onSelect: setSelected };
  const at = (index: number, toBar: (point: Sample) => Bar) => {
    const point = byBucket.get(index);
    return point ? toBar(point) : null;
  };

  return (
    <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface1, padding: 12, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ gap: 2, flexShrink: 1 }}>
          <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>Load</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Sampled every 5 s, the last 24 h kept in ~/.mlx-serve/paseo-metrics. Point at a bar to see what ran.</Text>
        </View>
        <View style={{ flexDirection: "row", gap: 4 }}>
          {TIMELINE_HOURS.map((h) => (
            <Pressable
              key={h}
              accessibilityRole="button"
              accessibilityLabel={`Show the last ${h} hours`}
              onPress={() => {
                setHours(h);
                setSelected(null);
              }}
              style={{ borderWidth: 1, borderColor: c.border, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: h === hours ? c.accent : c.surface2 }}
            >
              <Text style={{ color: h === hours ? c.accentForeground : c.foreground, fontSize: 12 }}>{h} h</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {query.error ? <Text style={{ color: c.statusDanger, fontSize: 12 }}>{String(query.error)}</Text> : null}
      {timeline ? (
        <>
          <BarRow
            {...rowProps}
            title="GPU"
            summary={latest?.gpu !== undefined ? `${latest.gpu}% now` : ""}
            guidePct={BUSY_PCT}
            bar={(index) => at(index, gpuBar)}
          />
          <BarRow
            {...rowProps}
            title="CPU"
            summary={latest?.cpuUse ? `apps ${latest.cpuUse.user}% + kernel ${latest.cpuUse.system}% now` : ""}
            guidePct={BUSY_PCT}
            partColor={c.foreground}
            bar={(index) => {
              const point = byBucket.get(index);
              return point ? cpuBar(point) : null;
            }}
          />
          <BarRow
            {...rowProps}
            title="Memory"
            summary={latest?.mem ? `${latest.mem.used} of ${latest.mem.total} GB, swap ${latest.mem.swap} GB now` : "not sampled yet"}
            bar={(index) => {
              const bar = at(index, memoryBar);
              return bar && bar.total > 0 ? bar : null;
            }}
          />
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{clock(timeline.from, false)}</Text>
            <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
              <Text style={{ color: c.accent, fontSize: 11 }}>■ mlx-serve</Text>
              <Text style={{ color: c.foreground, fontSize: 11 }}>■ kernel time (CPU)</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>■ everything else</Text>
              <Text style={{ color: c.statusWarning, fontSize: 11 }}>■ GPU or CPU ≥ 90%, memory pressure warning</Text>
              <Text style={{ color: c.statusDanger, fontSize: 11 }}>■ memory pressure critical</Text>
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>now</Text>
          </View>
          {shown ? (
            <Detail point={shown} cores={cores} theme={theme} seconds={seconds} />
          ) : (
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{timeline.points.length ? "Nothing was sampled at that time." : "No samples yet. The first ones arrive within 10 seconds."}</Text>
          )}
        </>
      ) : (
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Reading the timeline…</Text>
      )}
    </View>
  );
}
