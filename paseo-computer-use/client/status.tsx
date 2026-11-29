import { type PluginHostProps, type PluginPopoverProps, type PluginSidebarItemProps, useRpc } from "@getpaseo/plugin/client";
import { copyText, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { statusRpc, stopComputerUseRpc } from "../shared/contracts";
import { GRANT_COMMAND, showStatusRow, statusLabel, statusProblems } from "../shared/status";

export const STATUS_QUERY_KEY = ["computer-use", "status"];
const REFRESH_MS = 30_000;

export function useStatus() {
  const read = useRpc(statusRpc);
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: STATUS_QUERY_KEY, queryFn: () => read({}), refetchInterval: REFRESH_MS, staleTime: 10_000 });
  const recheck = useMutation({ mutationFn: () => read({ refresh: true }), onSuccess: (data) => queryClient.setQueryData(STATUS_QUERY_KEY, data) });
  return { query, recheck };
}

export function useStopAll() {
  const stop = useRpc(stopComputerUseRpc);
  const queryClient = useQueryClient();
  return useMutation({ mutationFn: () => stop({}), onSettled: () => queryClient.invalidateQueries({ queryKey: STATUS_QUERY_KEY }) });
}

const TONE_ICON = { ok: "MousePointerClick", warn: "TriangleAlert", bad: "CircleX" } as const;

export function StatusItem({ openPopover }: PluginSidebarItemProps) {
  const { query } = useStatus();
  if (query.data === undefined) return null;
  const count = query.data.enabledAgents.length;
  if (!showStatusRow(query.data.driver, count)) return null;
  const { label, tone } = statusLabel(query.data.driver, count);
  return <SidebarRow icon={TONE_ICON[tone]} label={label} onPress={() => openPopover(StatusPopover)} />;
}

function useStyles(theme: PluginHostProps["theme"], compact: boolean) {
  return useMemo(
    () => ({
      root: { padding: compact ? 16 : 14, gap: 10, minWidth: compact ? undefined : 300, backgroundColor: theme.colors.surface0 },
      heading: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      row: { flexDirection: "row" as const, justifyContent: "space-between" as const, gap: 12 },
      label: { color: theme.colors.foregroundMuted, fontSize: 13 },
      value: { color: theme.colors.foreground, fontSize: 13 },
      good: { color: theme.colors.statusSuccess, fontSize: 13 },
      bad: { color: theme.colors.statusDanger, fontSize: 13 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      code: { color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12, padding: 8, borderRadius: 6, backgroundColor: theme.colors.surface1 },
      actions: { flexDirection: "row" as const, gap: 16, flexWrap: "wrap" as const, paddingTop: 4 },
      primary: { color: theme.colors.accent, fontSize: 13, fontWeight: "600" as const },
      danger: { color: theme.colors.statusDanger, fontSize: 13, fontWeight: "600" as const },
      secondary: { color: theme.colors.foregroundMuted, fontSize: 13 },
    }),
    [theme, compact],
  );
}

function Granted({ value, styles }: { value: boolean | null | undefined; styles: ReturnType<typeof useStyles> }) {
  if (value === true) return <Text style={styles.good}>Granted</Text>;
  if (value === false) return <Text style={styles.bad}>Not granted</Text>;
  return <Text style={styles.label}>Unknown</Text>;
}

function Link({ label, onPress, style, disabled }: { label: string; onPress(): void; style: object; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}>
      <Text style={style}>{label}</Text>
    </Pressable>
  );
}

export function StatusPopover({ theme, layout, close }: PluginPopoverProps) {
  const styles = useStyles(theme, layout.compact);
  const { query, recheck } = useStatus();
  const stopAll = useStopAll();
  const [copied, setCopied] = useState(false);
  const data = query.data;
  if (data === undefined) return null;
  const { driver } = data;
  const problems = statusProblems(driver);
  const needsGrant = problems.some((problem) => problem === "accessibility" || problem === "screen-recording" || problem === "permissions-unknown");
  const count = data.enabledAgents.length;

  return (
    <View style={styles.root}>
      <Text style={styles.heading}>Computer use</Text>
      <View style={styles.row}>
        <Text style={styles.label}>cua-driver</Text>
        {driver.installed ? <Text style={styles.value}>{driver.version ?? "installed"}</Text> : <Text style={styles.bad}>Not installed</Text>}
      </View>
      {driver.installed ? (
        <>
          <View style={styles.row}>
            <Text style={styles.label}>Accessibility</Text>
            <Granted value={driver.permissions?.accessibility} styles={styles} />
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Screen Recording</Text>
            <Granted value={driver.permissions?.screenRecording} styles={styles} />
          </View>
        </>
      ) : null}
      <View style={styles.row}>
        <Text style={styles.label}>Agents with computer use on</Text>
        <Text style={styles.value}>{count}</Text>
      </View>
      {!driver.installed ? <Text style={styles.muted}>Install cua-driver from cua.ai/docs/cua-driver. Agents with computer use on start without it until then.</Text> : null}
      {needsGrant ? (
        <>
          <Text style={styles.muted}>
            Every cua-driver call is blocked until both are granted. Run this in a terminal, switch on CuaDriver under Privacy & Security for Accessibility and for Screen Recording when System Settings opens, then quit and reopen CuaDriver.
          </Text>
          <Text style={styles.code} selectable>
            {GRANT_COMMAND}
          </Text>
        </>
      ) : null}
      {driver.error !== null ? <Text style={styles.muted}>{driver.error}</Text> : null}
      <View style={styles.actions}>
        {needsGrant ? (
          <Link
            label={copied ? "Copied" : "Copy command"}
            style={styles.primary}
            onPress={() => {
              void copyText(GRANT_COMMAND).then(() => setCopied(true));
            }}
          />
        ) : null}
        <Link label={recheck.isPending ? "Checking…" : "Check again"} style={styles.secondary} disabled={recheck.isPending} onPress={() => recheck.mutate()} />
        {count > 0 ? (
          <Link
            label={stopAll.isPending ? "Stopping…" : "Stop computer use"}
            style={styles.danger}
            disabled={stopAll.isPending}
            onPress={() => stopAll.mutate(undefined, { onSuccess: () => close() })}
          />
        ) : null}
      </View>
      {stopAll.error ? <Text style={styles.bad}>{stopAll.error.message}</Text> : null}
    </View>
  );
}
