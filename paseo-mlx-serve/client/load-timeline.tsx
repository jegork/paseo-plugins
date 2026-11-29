import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { mlxShare, readTimeline, TIMELINE_HOURS, type Sample } from "../shared/timeline";

type Theme = PluginHostProps["theme"];
type Hours = (typeof TIMELINE_HOURS)[number];

const CHART_HEIGHT = 96;
const BUSY_PCT = 90;

function clock(t: number, seconds: boolean): string {
  return new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: seconds ? "2-digit" : undefined });
}

function Detail({ point, cores, theme, seconds }: { point: Sample; cores: number; theme: Theme; seconds: boolean }) {
  const c = theme.colors;
  const servers = Object.entries(point.servers).filter(([, load]) => (load.gpu ?? 0) >= 1 || (load.running ?? 0) > 0 || (load.waiting ?? 0) > 0);
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ color: c.foreground, fontSize: 12 }}>
        {clock(point.t, seconds)} · GPU {point.gpu === undefined ? "unknown" : `${point.gpu}%`} · CPU load {point.cpu} of {cores} cores
      </Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
        {point.top.length ? point.top.map((p) => `${p.name} ${p.pct}%`).join(" · ") : "No app used the GPU noticeably."}
      </Text>
      {servers.length ? (
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
          {servers
            .map(([name, load]) =>
              [`${name}: ${load.gpu ?? 0}% GPU`, load.running ? `${load.running} running` : null, load.waiting ? `${load.waiting} waiting` : null].filter(Boolean).join(", "),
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

  const shown = selected !== null ? byBucket.get(selected) : timeline?.points.at(-1);
  const seconds = hours === 1;

  return (
    <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface1, padding: 12, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ gap: 2, flexShrink: 1 }}>
          <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>GPU load</Text>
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
          <View style={{ height: CHART_HEIGHT, flexDirection: "row", alignItems: "flex-end", backgroundColor: c.surface0, borderRadius: 4 }} onPointerLeave={() => setSelected(null)}>
            <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, bottom: (CHART_HEIGHT * BUSY_PCT) / 100, borderTopWidth: 1, borderColor: c.statusWarning, opacity: 0.4 }} />
            {Array.from({ length: timeline.buckets }, (_, index) => {
              const point = byBucket.get(index);
              const gpu = point?.gpu ?? 0;
              const mlx = point ? mlxShare(point) : 0;
              return (
                <Pressable
                  key={index}
                  onHoverIn={() => setSelected(index)}
                  onPress={() => setSelected(index)}
                  style={{ flex: 1, height: "100%", justifyContent: "flex-end", opacity: selected === null || selected === index ? 1 : 0.55 }}
                >
                  <View style={{ height: `${gpu - mlx}%`, backgroundColor: gpu >= BUSY_PCT ? c.statusWarning : c.foregroundMuted, opacity: 0.6 }} />
                  <View style={{ height: `${mlx}%`, backgroundColor: c.accent }} />
                </Pressable>
              );
            })}
          </View>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{clock(timeline.from, false)}</Text>
            <View style={{ flexDirection: "row", gap: 12 }}>
              <Text style={{ color: c.accent, fontSize: 11 }}>■ mlx-serve</Text>
              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>■ other apps</Text>
              <Text style={{ color: c.statusWarning, fontSize: 11 }}>— 90%</Text>
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>now</Text>
          </View>
          {shown ? (
            <Detail point={shown} cores={timeline.cores} theme={theme} seconds={seconds} />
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
