import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { decideHoldRpc, type HoldCard, type HoldState } from "../shared/contracts";

const LABEL: Record<HoldState, string> = {
  pending: "Waiting for your OK",
  running: "Approved, running…",
  approved: "Approved and done",
  rejected: "Rejected, nothing was done",
  expired: "Expired, nothing was done",
  failed: "Approved, but it failed",
};

const ICON: Record<HoldState, string> = {
  pending: "ShieldQuestion",
  running: "LoaderCircle",
  approved: "ShieldCheck",
  rejected: "ShieldX",
  expired: "Clock",
  failed: "TriangleAlert",
};

type Decision = "approve" | "approve-app" | "reject";

export function HoldCardRow({ theme, layout, agentId, item }: PluginTimelineItemProps<HoldCard>) {
  const data = item.data;
  const decide = useRpc(decideHoldRpc);
  const [sent, setSent] = useState<"sending" | "accepted" | "expired" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const send = (decision: Decision) => {
    setSent("sending");
    setError(null);
    decide({ agentId, id: data.id, decision }).then(
      (result) => setSent(result.status),
      (cause: unknown) => {
        setSent(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  };
  // the server forgets holds when the plugin reloads, so a stale card learns it expired when pressed
  const state: HoldState = data.state === "pending" && sent === "expired" ? "expired" : data.state;
  const styles = useMemo(
    () => ({
      card: { backgroundColor: theme.colors.surface1, borderRadius: 10, padding: 12, gap: 8, borderWidth: 1, borderColor: state === "pending" ? theme.colors.statusWarning : theme.colors.border },
      header: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const, flexShrink: 1 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
      label: { color: theme.colors.foregroundMuted, fontSize: 12 },
      value: { color: theme.colors.foreground, fontSize: 13, fontFamily: "monospace" },
      danger: { color: theme.colors.statusDanger, fontSize: 13 },
      row: { flexDirection: "row" as const, gap: 8, flexWrap: "wrap" as const },
      thumbnail: { width: layout.compact ? 200 : 240, height: layout.compact ? 125 : 150, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border },
      button: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: theme.colors.accent },
      buttonText: { color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" as const },
      ghost: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border },
      ghostText: { color: theme.colors.foreground, fontSize: 13 },
    }),
    [theme, layout.compact, state],
  );
  const color = state === "failed" ? theme.colors.statusDanger : state === "approved" ? theme.colors.statusSuccess : state === "pending" ? theme.colors.statusWarning : theme.colors.foregroundMuted;
  const busy = sent === "sending" || sent === "accepted";
  const title = `Computer use: ${data.action}${data.app !== null ? ` in ${data.app}` : ""}`;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Icon name={ICON[state]} size={16} color={color} />
        <Text style={styles.title}>{title}</Text>
      </View>
      {data.requestedBy ? <Text style={styles.muted}>{`Asked by subagent ${data.requestedBy}`}</Text> : null}
      <Text style={styles.muted}>{`Tool: ${data.tool}${data.detail !== null ? ` · ${data.detail}` : ""}`}</Text>
      {data.text !== null ? (
        <View style={{ gap: 2 }}>
          <Text style={styles.label}>Text it will enter</Text>
          <Text style={styles.value} selectable>
            {data.text}
          </Text>
        </View>
      ) : null}
      {data.thumbnail !== null ? <Image source={{ uri: data.thumbnail }} style={styles.thumbnail} resizeMode="contain" accessibilityLabel={`The ${data.app ?? "target"} window now`} /> : null}
      <Text style={{ ...styles.muted, color }}>{LABEL[state]}</Text>
      {data.grantUntil !== null && data.app !== null ? <Text style={styles.muted}>{`Actions in ${data.app} are allowed until ${new Date(data.grantUntil).toLocaleTimeString()}.`}</Text> : null}
      {state === "failed" && data.error !== null ? (
        <Text style={styles.danger} selectable>
          {data.error}
        </Text>
      ) : null}
      {error !== null ? <Text style={styles.danger}>{error}</Text> : null}
      {state === "pending" ? (
        <>
          <View style={styles.row}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Approve: ${title}`} style={{ ...styles.button, opacity: busy ? 0.5 : 1 }} disabled={busy} onPress={() => send("approve")}>
              <Text style={styles.buttonText}>Approve</Text>
            </Pressable>
            {data.grantable && data.app !== null ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Approve and allow actions in ${data.app} for 10 minutes`}
                style={{ ...styles.ghost, opacity: busy ? 0.5 : 1 }}
                disabled={busy}
                onPress={() => send("approve-app")}
              >
                <Text style={styles.ghostText}>{`Allow ${data.app} for 10 min`}</Text>
              </Pressable>
            ) : null}
            <Pressable accessibilityRole="button" accessibilityLabel={`Reject: ${title}`} style={{ ...styles.ghost, opacity: busy ? 0.5 : 1 }} disabled={busy} onPress={() => send("reject")}>
              <Text style={styles.ghostText}>Reject</Text>
            </Pressable>
          </View>
          <Text style={styles.muted}>{`Expires at ${new Date(data.expiresAt).toLocaleTimeString()} if you do not decide.`}</Text>
        </>
      ) : null}
    </View>
  );
}
