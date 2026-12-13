import { type PluginScreenProps, usePaseo } from "@getpaseo/plugin/client";
import { ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import type { Overview, SkillRow } from "../shared/contracts";
import { findingsOf, INVOCATION_TEXT, skillKey } from "../shared/list";
import { BackLink, Button, Chip, type Styles, type Theme, useStyles } from "./kit";
import { useBusy, useRun } from "./queries";
import { SkillText } from "./skill-text";
import { Switches } from "./switches";

type Panel = "rename" | "move" | "remove" | "refine" | null;

interface DetailProps {
  theme: Theme;
  compact: boolean;
  skill: SkillRow;
  overview: Overview;
  navigation: PluginScreenProps["navigation"];
  /** the skill lives under another key after a rename or a move */
  onMoved(key: string): void;
  onBack(): void;
}

export function SkillDetail({ theme, compact, skill, overview, navigation, onMoved, onBack }: DetailProps) {
  const styles = useStyles(theme, compact);
  const run = useRun();
  const busy = useBusy();
  const [panel, setPanel] = useState<Panel>(null);
  const { name, scope } = skill;
  const own = skill.source === null && skill.linkTarget === null;
  const findings = findingsOf(overview.findings, skill);
  const fixed = skill.switches.filter((s) => s.locked !== null);
  const project = scope === null ? null : (overview.projects.find((p) => p.root === scope)?.name ?? scope);
  const toggle = (next: Panel) => setPanel(panel === next ? null : next);
  const props = { theme, styles, skill, overview, busy, run, onMoved, onDone: () => setPanel(null) };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: compact ? 16 : 24, gap: 16 }} keyboardShouldPersistTaps="handled">
      <BackLink theme={theme} label={compact ? "All skills" : "Close"} onPress={onBack} />
      <View style={{ gap: 4 }}>
        <Text style={styles.title}>{name}</Text>
        <Text style={styles.muted}>
          {skill.linkTarget !== null ? "Linked from another tool" : skill.source !== null ? `From ${skill.source}` : "Yours"}
          {project === null ? "" : ` · in ${project}`}
        </Text>
      </View>
      <Text style={styles.text}>{skill.description || "This skill has no description, so no agent knows when to load it."}</Text>
      <View style={{ gap: 6, alignItems: "flex-start" }}>
        <Switches theme={theme} skill={skill} />
        <Text style={styles.muted}>{INVOCATION_TEXT[skill.invocation]}</Text>
        {fixed.map(({ tool, locked }) => (
          <Text key={tool} style={styles.muted}>
            {locked}
          </Text>
        ))}
      </View>
      {findings.length === 0 ? null : (
        <View style={styles.box}>
          {findings.map((f) => (
            <Text key={f.check + f.message} style={f.severity === "error" ? styles.bad : f.severity === "warn" ? styles.text : styles.muted}>
              {f.message}
            </Text>
          ))}
        </View>
      )}
      <View style={styles.inline}>
        {skill.outdated ? <Button theme={theme} kind="primary" icon="Download" label={run.isPending && run.variables.type === "update" ? "Updating…" : "Update"} disabled={busy} onPress={() => run.mutate({ type: "update", name })} /> : null}
        {own ? <Button theme={theme} icon="WandSparkles" label="Refine" onPress={() => toggle("refine")} /> : null}
        {own ? <Button theme={theme} icon="Pencil" label="Rename" onPress={() => toggle("rename")} /> : null}
        {skill.linkTarget === null && (overview.projects.length > 0 || scope !== null) ? <Button theme={theme} icon="FolderInput" label="Move" onPress={() => toggle("move")} /> : null}
        {skill.linkTarget === null ? <Button theme={theme} icon="Trash2" label="Remove" onPress={() => toggle("remove")} /> : null}
      </View>
      {panel === "rename" ? <RenamePanel {...props} /> : null}
      {panel === "move" ? <MovePanel {...props} /> : null}
      {panel === "remove" ? <RemovePanel {...props} onGone={onBack} /> : null}
      {panel === "refine" ? <RefinePanel theme={theme} styles={styles} skill={skill} navigation={navigation} onDone={() => setPanel(null)} /> : null}
      <Text style={styles.mono} selectable>
        {skill.linkTarget ?? skill.dir}
      </Text>
      <View style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 16 }}>
        <SkillText styles={styles} scope={scope} name={name} />
      </View>
    </ScrollView>
  );
}

interface PanelProps {
  theme: Theme;
  styles: Styles;
  skill: SkillRow;
  overview: Overview;
  busy: boolean;
  run: ReturnType<typeof useRun>;
  onMoved(key: string): void;
  onDone(): void;
}

function RenamePanel({ theme, styles, skill, busy, run, onMoved }: PanelProps) {
  const { name, scope } = skill;
  const [to, setTo] = useState(name);
  const submit = () => run.mutate({ type: "rename", scope, name, to: to.trim() }, { onSuccess: () => onMoved(skillKey({ scope, name: to.trim() })) });
  const ready = to.trim() !== "" && to.trim() !== name && !busy;
  return (
    <View style={styles.box}>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <TextInput style={[styles.input, styles.grow]} value={to} onChangeText={setTo} onSubmitEditing={() => ready && submit()} autoFocus autoCapitalize="none" autoCorrect={false} accessibilityLabel="New name" />
        <Button theme={theme} kind="primary" label={run.isPending ? "Renaming…" : "Rename"} disabled={!ready} onPress={submit} />
      </View>
      <Text style={styles.muted}>Your other skills that mention it are changed too. Files from other repos are left alone.</Text>
    </View>
  );
}

function MovePanel({ theme, styles, skill, overview, busy, run, onMoved }: PanelProps) {
  const { name, scope } = skill;
  const targets = [{ root: null as string | null, name: "All projects (home)" }, ...overview.projects].filter((target) => target.root !== scope);
  const [to, setTo] = useState<string | null | undefined>(targets.length === 1 ? targets[0]!.root : undefined);
  return (
    <View style={styles.box}>
      <View accessibilityRole="radiogroup" style={styles.inline}>
        {targets.map((target) => (
          <Chip key={target.root ?? "home"} theme={theme} role="radio" label={target.name} on={to === target.root} onPress={() => setTo(target.root)} />
        ))}
      </View>
      <View style={{ alignItems: "flex-start" }}>
        <Button
          theme={theme}
          kind="primary"
          label={run.isPending ? "Moving…" : "Move"}
          disabled={to === undefined || busy}
          onPress={() => {
            if (to !== undefined) run.mutate({ type: "move", scope, name, to }, { onSuccess: () => onMoved(skillKey({ scope: to, name })) });
          }}
        />
      </View>
      <Text style={styles.muted}>In a project, only agents working there see it.</Text>
    </View>
  );
}

function RemovePanel({ theme, styles, skill, busy, run, onDone, onGone }: PanelProps & { onGone(): void }) {
  const { name, scope, source } = skill;
  return (
    <View style={styles.box}>
      <Text style={styles.text}>{source === null ? `Delete ${name} and its files? There is no copy to install it from again.` : `Remove ${name}? You can install it again from ${source}.`}</Text>
      <View style={styles.inline}>
        <Button theme={theme} kind="danger" label={run.isPending ? "Removing…" : "Remove"} disabled={busy} onPress={() => run.mutate({ type: "remove", scope, name }, { onSuccess: onGone })} />
        <Button theme={theme} label="Keep it" onPress={onDone} />
      </View>
    </View>
  );
}

const refinePrompt = (dir: string) =>
  `Refine the skill at ${dir}/SKILL.md. Read it fully first, then tighten the description so agents know when to load it, fix unclear steps, and keep the frontmatter valid. Do not rename the skill.`;

interface RefineProps {
  theme: Theme;
  styles: Styles;
  skill: SkillRow;
  navigation: PluginScreenProps["navigation"];
  onDone(): void;
}

function RefinePanel({ theme, styles, skill, navigation, onDone }: RefineProps) {
  const paseo = usePaseo();
  const toast = useToast();
  const providers = useQuery({
    queryKey: ["skillet", "providers"],
    queryFn: async () => (await paseo.providers.snapshot()).entries.flatMap((entry) => {
      const model = entry.models?.find((m) => m.isDefault) ?? entry.models?.[0];
      return entry.status === "ready" && entry.enabled !== false && model !== undefined ? [{ id: entry.provider, label: entry.label ?? entry.provider, model: model.id, modelLabel: model.label }] : [];
    }),
    staleTime: 5 * 60_000,
  });
  const start = useMutation({
    mutationFn: (provider: string) =>
      // the folder that holds the skills, so that agents for different skills share one workspace
      paseo.agents.create({ config: { provider }, cwd: skill.scope ?? skill.dir.slice(0, skill.dir.lastIndexOf("/")), title: `Refine ${skill.name}`, prompt: refinePrompt(skill.dir) }),
    onSuccess: (agent) => {
      onDone();
      if (navigation === undefined) toast.show(`Started an agent on ${skill.name}`, { variant: "success" });
      else navigation.openAgent({ agentId: agent.id });
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <View style={styles.box}>
      <Text style={styles.text}>Start an agent that rewrites this skill with you:</Text>
      <View style={styles.inline}>
        {providers.data?.map(({ id, label, model, modelLabel }) => <Button key={id} theme={theme} label={start.isPending && start.variables === `${id}/${model}` ? "Starting…" : `${label} · ${modelLabel}`} disabled={start.isPending} onPress={() => start.mutate(`${id}/${model}`)} />)}
        {providers.isPending ? <Text style={styles.muted}>Looking for agents…</Text> : null}
        {providers.data?.length === 0 ? <Text style={styles.muted}>No agent is ready on this host.</Text> : null}
        {providers.error ? <Text style={styles.bad}>{providers.error.message}</Text> : null}
      </View>
    </View>
  );
}
