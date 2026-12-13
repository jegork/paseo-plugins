import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Overview, SyncStatus } from "../shared/contracts";
import { ago, countFor, FILTER_LABEL, type Filter, FILTERS, type Group, groupSkills, looseFindings, needsAttention, skillKey, syncLabel } from "../shared/list";
import { AddModal } from "./add";
import { SkillDetail } from "./detail";
import { Button, Chip, Empty, InvocationTag, type Styles, type Theme, useStyles } from "./kit";
import { useBusy, useCheck, useOverview, useRun, useSyncStatus } from "./queries";
import { Switches } from "./switches";
import { SyncModal } from "./sync";

export function SkillsScreen({ theme, layout, params, navigation }: PluginScreenProps) {
  const styles = useStyles(theme, layout.compact);
  const overview = useOverview();
  const check = useCheck();
  // the pill opens this screen on one skill
  const asked = params.name === undefined ? null : skillKey({ name: params.name, scope: params.scope ?? null });
  const [selected, setSelected] = useState(asked);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (asked !== null) setSelected(asked);
  }, [asked]);
  useEffect(() => check.mutate(false), []);

  const data = overview.data;
  if (data === undefined) {
    return <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>{overview.error ? <Empty styles={styles}>{overview.error.message}</Empty> : <Loading />}</View>;
  }
  const open = data.skills.find((skill) => skillKey(skill) === selected);
  const detail = open === undefined ? null : <SkillDetail key={skillKey(open)} theme={theme} compact={layout.compact} skill={open} overview={data} navigation={navigation} onMoved={setSelected} onBack={() => setSelected(null)} />;
  if (layout.compact && detail !== null) return <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>{detail}</View>;
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: theme.colors.surface0 }}>
      <View style={{ flex: 1, minWidth: 0, maxWidth: layout.compact || detail === null ? undefined : 560 }}>
        <SkillList theme={theme} styles={styles} compact={layout.compact} overview={data} {...{ filter, setFilter, query, setQuery, selected, setSelected, check }} />
      </View>
      {detail === null ? null : <View style={{ flex: 1, minWidth: 0, borderLeftWidth: 1, borderColor: theme.colors.border }}>{detail}</View>}
    </View>
  );
}

interface ListProps {
  theme: Theme;
  styles: Styles;
  compact: boolean;
  overview: Overview;
  filter: Filter;
  setFilter(filter: Filter): void;
  query: string;
  setQuery(query: string): void;
  selected: string | null;
  setSelected(key: string): void;
  check: ReturnType<typeof useCheck>;
}

function SkillList({ theme, styles, compact, overview, filter, setFilter, query, setQuery, selected, setSelected, check }: ListProps) {
  const run = useRun();
  const busy = useBusy();
  const syncQuery = useSyncStatus();
  const sync: SyncStatus | undefined = syncQuery.error === null ? syncQuery.data : { state: "unusable", reason: syncQuery.error.message };
  const [modal, setModal] = useState<"add" | "sync" | null>(null);
  const groups = useMemo(() => groupSkills(overview, filter, query), [overview, filter, query]);
  const counts = useMemo(() => new Map(FILTERS.map((f) => [f, countFor(overview, f)])), [overview]);
  const attention = useMemo(() => needsAttention(overview.findings), [overview]);
  const loose = looseFindings(overview);
  const outdated = counts.get("updates") ?? 0;
  const pad = compact ? 16 : 24;
  // an empty filter is only noise, unless it is the one you are in
  const filters = FILTERS.filter((f) => f === "all" || f === filter || (counts.get(f) ?? 0) > 0 || (f === "attention" && loose.length > 0));

  return (
    <>
      <View style={{ paddingHorizontal: pad, paddingTop: compact ? 12 : 20, paddingBottom: 12, gap: 12, borderBottomWidth: 1, borderColor: theme.colors.border }}>
        <View style={styles.inline}>
          <Button theme={theme} kind="primary" icon="Plus" label="Add a skill" onPress={() => setModal("add")} />
          {outdated > 0 ? <Button theme={theme} icon="Download" label={run.isPending && run.variables.type === "update" ? "Updating…" : `Update ${outdated}`} disabled={busy} onPress={() => run.mutate({ type: "update", name: null })} /> : null}
          {sync?.state === "missing" ? null : <Button theme={theme} icon="RefreshCw" label={syncLabel(sync)} disabled={sync === undefined} onPress={() => setModal("sync")} />}
          <Pressable accessibilityRole="button" accessibilityLabel="Check for updates now" disabled={check.isPending} onPress={() => check.mutate(true)}>
            <Text style={styles.muted}>{check.isPending ? "Checking for updates…" : overview.checkedAt === null ? "Check for updates" : `Updates checked ${ago(overview.checkedAt, Date.now())}`}</Text>
          </Pressable>
        </View>
        <TextInput style={styles.input} value={query} onChangeText={setQuery} placeholder="Find a skill by name, text or repo" placeholderTextColor={theme.colors.foregroundMuted} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Find a skill" />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 6 }} keyboardShouldPersistTaps="handled">
          {filters.map((f) => (
            <Chip key={f} theme={theme} role="radio" label={`${FILTER_LABEL[f]} ${(counts.get(f) ?? 0) + (f === "attention" ? loose.length : 0)}`} on={f === filter} onPress={() => setFilter(f)} />
          ))}
        </ScrollView>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        {filter === "attention" && loose.length > 0 ? (
          <View style={{ paddingHorizontal: pad, paddingTop: 16 }}>
            <View style={styles.box}>
              {loose.map((f) => (
                <Text key={`${f.project}${f.message}`} style={styles.text}>
                  {f.project === null ? "" : `${overview.projects.find((p) => p.root === f.project)?.name ?? f.project}: `}
                  {f.message}
                </Text>
              ))}
            </View>
          </View>
        ) : null}
        {filter === "attention" && overview.findings.some((f) => f.check === "readme") ? (
          <View style={{ paddingHorizontal: pad, paddingTop: 12, alignItems: "flex-start" }}>
            <Button theme={theme} icon="ListRestart" label="Rebuild the README index" disabled={busy} onPress={() => run.mutate({ type: "readme" })} />
          </View>
        ) : null}
        {groups.map((group) => (
          <GroupRows key={group.key} {...{ theme, styles, compact, group, pad, attention, selected, setSelected }} />
        ))}
        {groups.length === 0 && loose.length === 0 ? <Empty styles={styles}>{query === "" ? "Nothing here." : `No skill matches “${query}”.`}</Empty> : null}
      </ScrollView>
      <AddModal theme={theme} compact={compact} open={modal === "add"} onClose={() => setModal(null)} />
      {sync === undefined ? null : <SyncModal theme={theme} compact={compact} status={sync} open={modal === "sync"} onClose={() => setModal(null)} />}
    </>
  );
}

interface GroupProps {
  theme: Theme;
  styles: Styles;
  compact: boolean;
  group: Group;
  pad: number;
  attention: Set<string>;
  selected: string | null;
  setSelected(key: string): void;
}

function GroupRows({ theme, styles, compact, group, pad, attention, selected, setSelected }: GroupProps) {
  return (
    <View>
      <Text accessibilityRole="header" style={[styles.section, { paddingHorizontal: pad, paddingTop: 20, paddingBottom: 6 }]}>
        {group.title}
        {`  ${group.skills.length}`}
      </Text>
      {group.skills.map((skill) => {
        const key = skillKey(skill);
        return (
          <View key={key} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: pad, backgroundColor: key === selected ? theme.colors.surface1 : "transparent" }}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Open ${skill.name}`} onPress={() => setSelected(key)} style={({ pressed }) => ({ flex: 1, minWidth: 0, paddingVertical: compact ? 10 : 8, gap: 1, opacity: pressed ? 0.7 : 1 })}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={[styles.name, { flexShrink: 1 }]} numberOfLines={1}>
                  {skill.name}
                </Text>
                <InvocationTag theme={theme} invocation={skill.invocation} />
                {attention.has(key) ? <Icon name="TriangleAlert" size={13} color={theme.colors.statusWarning} /> : null}
                {skill.outdated ? <Icon name="ArrowUpCircle" size={13} color={theme.colors.foregroundMuted} /> : null}
              </View>
              <Text style={styles.muted} numberOfLines={1}>
                {skill.description || "No description"}
              </Text>
            </Pressable>
            <Switches theme={theme} skill={skill} />
          </View>
        );
      })}
    </View>
  );
}
