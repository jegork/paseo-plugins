import { type PluginButtonContentProps, type PluginButtonIconProps, type PluginButtonRegistration, type PluginClientContext, useAgent, usePaseo } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { AvailableSkill } from "../shared/contracts";
import { ago, commandText, INVOCATION_TEXT, matchesText } from "../shared/list";
import { BackLink, Button, Empty, InvocationTag, type Styles, type Theme, useStyles } from "./kit";
import { useAvailable, useUsed } from "./queries";
import { SkillText } from "./skill-text";

const ICON = "BookOpen";
const SHEET = { wide: { height: 440, width: 400 }, compact: { flex: 1, minHeight: 420 } };

type Manage = (skill: { name: string; scope: string | null }) => void;

interface Row extends AvailableSkill {
  used: { count: number; lastAt: string } | null;
}

const KIND: Record<AvailableSkill["kind"], string> = { own: "yours", vendored: "", project: "this project", "built-in": "" };
const origin = (skill: AvailableSkill) => skill.source ?? KIND[skill.kind];

/** the label of a pill is plain text, so its icon, which is mounted only while the pill shows, keeps the count */
function pillIcon(agentId: string, pill: { current?: PluginButtonRegistration }) {
  return function SkillsIcon({ size, color }: PluginButtonIconProps) {
    const status = useAgent(agentId, (agent) => agent.status);
    const count = useUsed(agentId, status).data?.skills.length ?? 0;
    useEffect(() => pill.current?.update({ label: count === 0 ? "Skills" : `${count} skill${count === 1 ? "" : "s"} used` }), [count]);
    return <Icon name={ICON} size={size} color={color} />;
  };
}

export function skillsButton(agentId: string, pill: { current?: PluginButtonRegistration }, manage: Manage) {
  return {
    title: "Skills in this chat",
    label: "Skills",
    icon: pillIcon(agentId, pill),
    // older hosts open the popover without the agent's id
    behavior: { kind: "popover" as const, Content: (props: PluginButtonContentProps) => <SkillsPopover {...props} agentId={agentId} manage={manage} /> },
  };
}

type PopoverProps = Pick<PluginButtonContentProps, "theme" | "layout" | "close"> & { agentId: string; manage: Manage };

export function SkillsPopover({ theme, layout, close, agentId, manage }: PopoverProps) {
  const styles = useStyles(theme, layout.compact);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const used = useUsed(agentId, useAgent(agentId, (agent) => agent.status));
  const available = useAvailable(agentId);
  const rows = useMemo(() => joinRows(available.data?.skills ?? [], used.data?.skills ?? []), [available.data, used.data]);
  const shown = rows.filter((row) => matchesText(query, row.name, row.description, row.source));
  const open = rows.find((row) => row.name === selected);

  if (open !== undefined) {
    return (
      <View style={layout.compact ? SHEET.compact : SHEET.wide}>
        <SkillCard theme={theme} styles={styles} skill={open} agentId={agentId} onBack={() => setSelected(null)} close={close} manage={manage} />
      </View>
    );
  }
  const inChat = shown.filter((row) => row.used !== null);
  const rest = shown.filter((row) => row.used === null && row.onDisk !== null);
  const builtIn = shown.filter((row) => row.used === null && row.onDisk === null);
  const list = (skills: Row[]) => skills.map((row) => <SkillLine key={row.name} theme={theme} styles={styles} row={row} onPress={() => setSelected(row.name)} />);
  return (
    <View style={layout.compact ? SHEET.compact : SHEET.wide}>
      <View style={{ padding: 10 }}>
        <TextInput style={styles.input} value={query} onChangeText={setQuery} placeholder="Find a skill" placeholderTextColor={theme.colors.foregroundMuted} autoCapitalize="none" autoCorrect={false} accessibilityLabel="Find a skill" />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 12 }} keyboardShouldPersistTaps="handled">
        {query === "" || inChat.length > 0 ? <Heading styles={styles} title="Used in this chat" count={inChat.length} /> : null}
        {list(inChat)}
        {query === "" && inChat.length === 0 && !used.isPending ? <Text style={[styles.muted, { paddingHorizontal: 12, paddingBottom: 8 }]}>{used.error?.message ?? "None so far."}</Text> : null}
        {rest.length > 0 ? <Heading styles={styles} title="Available" count={rest.length} /> : null}
        {list(rest)}
        {builtIn.length > 0 ? <Heading styles={styles} title="Built into the agent" count={builtIn.length} /> : null}
        {list(builtIn)}
        {available.isPending ? <Empty styles={styles}>Asking the agent…</Empty> : null}
        {available.error ? <Empty styles={styles}>{available.error.message}</Empty> : null}
        {available.data !== undefined && shown.length === 0 ? <Empty styles={styles}>{query === "" ? "This agent has no skills." : `No skill matches “${query}”.`}</Empty> : null}
      </ScrollView>
    </View>
  );
}

/** used skills first, in the order they came; one that is gone since is still shown by name */
function joinRows(available: AvailableSkill[], used: { name: string; count: number; lastAt: string }[]): Row[] {
  const known = new Map(available.map((skill) => [skill.name, skill]));
  const gone = (name: string): AvailableSkill => ({ name, description: "", argumentHint: "", kind: "built-in", source: null, invocation: null, onDisk: null, command: null });
  const names = new Set(used.map((u) => u.name));
  return [...used.map((u) => ({ ...(known.get(u.name) ?? gone(u.name)), used: u })), ...available.filter((skill) => !names.has(skill.name)).map((skill) => ({ ...skill, used: null }))];
}

function Heading({ styles, title, count }: { styles: Styles; title: string; count: number }) {
  return (
    <Text accessibilityRole="header" style={[styles.section, { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 }]}>
      {title}
      {count > 0 ? `  ${count}` : ""}
    </Text>
  );
}

function SkillLine({ theme, styles, row, onPress }: { theme: Theme; styles: Styles; row: Row; onPress(): void }) {
  const side = row.used === null ? origin(row) : `${row.used.count > 1 ? `${row.used.count}× · ` : ""}${ago(row.used.lastAt, Date.now())}`;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={row.name} onPress={onPress} style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 7, gap: 1, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={[styles.grow, { flexDirection: "row", alignItems: "center", gap: 6 }]}>
          <Text style={[styles.name, { flexShrink: 1 }]} numberOfLines={1}>
            {row.name}
          </Text>
          <InvocationTag theme={theme} invocation={row.invocation} />
        </View>
        <Text style={[styles.muted, { flexShrink: 0, maxWidth: "50%" }]} numberOfLines={1}>
          {side}
        </Text>
      </View>
      {row.description === "" ? null : (
        <Text style={styles.muted} numberOfLines={1}>
          {row.description}
        </Text>
      )}
    </Pressable>
  );
}

interface CardProps {
  theme: Theme;
  styles: Styles;
  skill: Row;
  agentId: string;
  onBack(): void;
  close(): void;
  manage: Manage;
}

function SkillCard({ theme, styles, skill, agentId, onBack, close, manage }: CardProps) {
  const paseo = usePaseo();
  const [args, setArgs] = useState("");
  // queued, so that starting a skill never cuts off what the agent is doing
  const send = useMutation({ mutationFn: () => paseo.agents.ref(agentId).send(commandText(skill.command!, args), { activeTurnBehavior: "queue" }), onSuccess: close });
  const { onDisk } = skill;
  return (
    <View style={{ flex: 1, padding: 12, gap: 10 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <BackLink theme={theme} label="All skills" onPress={onBack} />
        {onDisk === null ? null : (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              close();
              manage({ name: skill.name, scope: onDisk.scope });
            }}
          >
            <Text style={styles.muted}>Manage</Text>
          </Pressable>
        )}
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 10 }} keyboardShouldPersistTaps="handled">
        <View style={{ gap: 2 }}>
          <Text style={styles.title}>{skill.name}</Text>
          {origin(skill) === "" ? null : <Text style={styles.muted}>{origin(skill)}</Text>}
        </View>
        {skill.description === "" ? null : <Text style={styles.text}>{skill.description}</Text>}
        {skill.invocation === null ? null : <Text style={styles.muted}>{INVOCATION_TEXT[skill.invocation]}</Text>}
        {skill.command !== null ? (
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <TextInput
              style={[styles.input, styles.grow]}
              value={args}
              onChangeText={setArgs}
              onSubmitEditing={() => send.mutate()}
              placeholder={skill.argumentHint || "Add a note (optional)"}
              placeholderTextColor={theme.colors.foregroundMuted}
              accessibilityLabel="Arguments"
            />
            <Button theme={theme} kind="primary" label={send.isPending ? "Sending…" : "Run"} disabled={send.isPending} onPress={() => send.mutate()} />
          </View>
        ) : skill.invocation === "agent" ? null : (
          <Text style={styles.muted}>This chat does not offer it as a command. A chat started later may.</Text>
        )}
        {send.error ? <Text style={styles.bad}>{send.error.message}</Text> : null}
        {onDisk === null ? null : <SkillText styles={styles} scope={onDisk.scope} name={skill.name} />}
      </ScrollView>
    </View>
  );
}

interface ListedAgent {
  id: string;
  workspaceId?: string | null;
  background?: boolean;
  archivedAt?: string | null;
}

/** one pill per agent; the host mounts only the ones whose composer is on screen */
export function contributePills(client: PluginClientContext, manage: Manage): () => void {
  const pills = new Map<string, { workspaceId: string; registration: PluginButtonRegistration }>();
  const lifetime = new AbortController();

  const remove = (agentId: string) => {
    pills.get(agentId)?.registration.remove();
    pills.delete(agentId);
  };
  const follow = ({ id, workspaceId, background, archivedAt }: ListedAgent) => {
    if (lifetime.signal.aborted) return;
    if (!workspaceId || background || archivedAt) return remove(id);
    // agents report every turn, and registering again would mount the pill anew
    if (pills.get(id)?.workspaceId === workspaceId) return;
    remove(id);
    const pill: { current?: PluginButtonRegistration } = {};
    const registration = client.addComposerPill({ id: "skills", workspaceId, agentId: id, button: skillsButton(id, pill, manage) });
    pill.current = registration;
    pills.set(id, { workspaceId, registration });
  };

  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) =>
      subscription.subscribe({
        snapshot: ({ entries }) => {
          const listed = new Set(entries.map(({ agent }) => agent.id));
          for (const id of [...pills.keys()]) if (!listed.has(id)) remove(id);
          for (const { agent } of entries) follow(agent);
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          if (message.payload.kind === "remove") remove(message.payload.agentId);
          else follow(message.payload.agent);
        },
      }),
    )
    .catch((error: unknown) => {
      if (!lifetime.signal.aborted) console.error("[skillet] could not follow agents", error);
    });

  return () => {
    lifetime.abort();
    for (const id of [...pills.keys()]) remove(id);
  };
}
