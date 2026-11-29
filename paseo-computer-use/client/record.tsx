import type { PluginHostProps, PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Text, View } from "react-native";
import type { ActionItem, ApprovalItem, SwitchResult } from "../shared/contracts";

function useRowStyles(theme: PluginHostProps["theme"]) {
  return useMemo(
    () => ({
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8, paddingVertical: 3, flexWrap: "wrap" as const },
      action: { color: theme.colors.foreground, fontSize: 13, fontWeight: "500" as const },
      app: { color: theme.colors.foreground, fontSize: 13 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
      error: { color: theme.colors.statusDanger, fontSize: 12 },
      warn: { color: theme.colors.statusWarning, fontSize: 13, fontWeight: "500" as const },
    }),
    [theme],
  );
}

const STATUS_ICON = { running: "LoaderCircle", completed: "Check", failed: "CircleX", canceled: "Ban" } as const;

export function ActionRow({ theme, item }: PluginTimelineItemProps<ActionItem>) {
  const styles = useRowStyles(theme);
  const data = item.data;
  const tint = data.status === "failed" ? theme.colors.statusDanger : theme.colors.foregroundMuted;
  return (
    <View style={styles.row} accessibilityLabel={`Computer use: ${data.action}${data.app ? ` in ${data.app}` : ""}, ${data.status}`}>
      <Icon name={data.kind === "read" ? "Eye" : "MousePointerClick"} size={14} color={theme.colors.foregroundMuted} />
      <Text style={styles.action}>{data.action}</Text>
      {data.app !== null ? <Text style={styles.app}>{data.app}</Text> : null}
      {data.detail !== null ? (
        <Text style={styles.muted} numberOfLines={1}>
          {data.detail}
        </Text>
      ) : null}
      {data.screenshot ? <Icon name="Image" size={13} color={theme.colors.foregroundMuted} /> : null}
      <Icon name={STATUS_ICON[data.status]} size={13} color={tint} />
      {data.error !== null ? (
        <Text style={styles.error} numberOfLines={2}>
          {data.error}
        </Text>
      ) : null}
    </View>
  );
}

export function ApprovalRow({ theme, item }: PluginTimelineItemProps<ApprovalItem>) {
  const styles = useRowStyles(theme);
  const data = item.data;
  return (
    <View style={styles.row}>
      <Icon name="ShieldAlert" size={14} color={theme.colors.statusWarning} />
      <Text style={styles.warn}>Needs your OK: {data.action}</Text>
      {data.app !== null ? <Text style={styles.app}>in {data.app}</Text> : null}
      {data.detail !== null ? (
        <Text style={styles.muted} numberOfLines={2}>
          {data.detail}
        </Text>
      ) : null}
    </View>
  );
}

const APPLIED_TEXT: Record<SwitchResult["applied"], string> = {
  now: "session reopened",
  "after-turn": "takes effect when the current turn ends",
  "next-open": "takes effect the next time this agent opens",
  "reopen-failed": "saved, but the session could not be reopened; it changes the next time this agent opens",
};

export function SwitchRow({ theme, item }: PluginTimelineItemProps<SwitchResult>) {
  const styles = useRowStyles(theme);
  return (
    <View style={styles.row}>
      <Icon name={item.data.enabled ? "MousePointerClick" : "MouseOff"} size={14} color={theme.colors.foregroundMuted} />
      <Text style={styles.muted}>
        Computer use {item.data.enabled ? "on" : "off"}: {APPLIED_TEXT[item.data.applied]}
      </Text>
    </View>
  );
}
